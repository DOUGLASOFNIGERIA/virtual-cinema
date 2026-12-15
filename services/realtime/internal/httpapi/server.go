// Package httpapi is the public HTTP surface of the realtime service.
//
// Everything that changes a room lives here: the REST endpoints the frontends
// call, and the WebSocket entry point that hands a connection to the hub.
package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"virtualcinema/realtime/internal/auth"
	"virtualcinema/realtime/internal/config"
	"virtualcinema/realtime/internal/edge"
	"virtualcinema/realtime/internal/hub"
	"virtualcinema/realtime/internal/store"
)

// Server wires the stores, the verifier and the hub into one handler.
type Server struct {
	cfg      *config.Config
	store    *store.Store
	mongo    *store.Mongo
	edge     *edge.Client
	verifier *auth.Verifier
	hub      *hub.Hub
	logger   *log.Logger
	started  time.Time
}

// New builds the server.
func New(
	cfg *config.Config,
	pg *store.Store,
	mongo *store.Mongo,
	edgeClient *edge.Client,
	verifier *auth.Verifier,
	h *hub.Hub,
	logger *log.Logger,
) *Server {
	return &Server{
		cfg:      cfg,
		store:    pg,
		mongo:    mongo,
		edge:     edgeClient,
		verifier: verifier,
		hub:      h,
		logger:   logger,
		started:  time.Now(),
	}
}

// Handler returns the routed, instrumented handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/v1/parties", s.listParties)
	mux.HandleFunc("POST /api/v1/parties", s.createParty)
	mux.HandleFunc("POST /api/v1/parties/join", s.joinByCode)
	mux.HandleFunc("GET /api/v1/parties/{id}", s.getParty)
	mux.HandleFunc("POST /api/v1/parties/{id}/join", s.joinParty)
	mux.HandleFunc("POST /api/v1/parties/{id}/leave", s.leaveParty)
	mux.HandleFunc("POST /api/v1/parties/{id}/status", s.setStatus)
	mux.HandleFunc("POST /api/v1/parties/{id}/extend", s.extendParty)
	mux.HandleFunc("GET /api/v1/parties/{id}/messages", s.messages)
	mux.HandleFunc("GET /api/v1/parties/{id}/presence", s.presence)
	mux.HandleFunc("POST /api/v1/parties/{id}/invites", s.createInvite)
	mux.HandleFunc("GET /api/v1/invites/{token}", s.previewInvite)
	mux.HandleFunc("POST /api/v1/invites/{token}/accept", s.acceptInvite)
	mux.HandleFunc("GET /api/v1/me/parties", s.listParties)
	mux.HandleFunc("GET /api/v1/me/activity", s.activity)
	mux.HandleFunc("GET /ws/parties/{id}", s.socket)

	return s.recoverer(s.cors(s.logRequests(mux)))
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				s.logger.Printf("[realtime] panic serving %s %s: %v", r.Method, r.URL.Path, recovered)
				writeError(w, http.StatusInternalServerError, "internal_error", "Something went wrong.")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func (s *Server) cors(next http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(s.cfg.AllowedOrigins))
	for _, origin := range s.cfg.AllowedOrigins {
		allowed[origin] = struct{}{}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			if _, ok := allowed["*"]; ok {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else if _, ok := allowed[origin]; ok {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Credentials", "true")
			}
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization,Content-Type,Idempotency-Key")
		w.Header().Set("Access-Control-Max-Age", "600")

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	request *http.Request
	status  int
	drained bool
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	// A request rejected before its body was read (auth, validation) must have
	// the body drained first, otherwise the client sees a connection reset on
	// Windows instead of the real error response.
	if code >= 400 && !r.drained && r.request != nil && r.request.Body != nil {
		r.drained = true
		_, _ = io.Copy(io.Discard, io.LimitReader(r.request.Body, 1<<20))
	}
	r.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// Hijack is required by the WebSocket upgrader, which takes over the raw
// connection. Without this delegation every upgrade would fail with a 500.
func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := r.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("httpapi: response writer does not support hijacking")
	}
	return hijacker.Hijack()
}

func (r *statusRecorder) Flush() {
	if flusher, ok := r.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, request: r, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		s.logger.Printf("[realtime] %s %s %d %s", r.Method, r.URL.Path, recorder.status, time.Since(start).Round(time.Millisecond))
	})
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	body := map[string]any{
		"service": "realtime",
		"status":  "ok",
		"uptime":  time.Since(s.started).Round(time.Second).String(),
		"checks":  map[string]string{},
	}
	checks := body["checks"].(map[string]string)
	status := http.StatusOK

	if err := s.store.Ping(ctx); err != nil {
		checks["postgres"] = "down"
		status = http.StatusServiceUnavailable
	} else {
		checks["postgres"] = "ok"
	}

	if err := s.mongo.Ping(ctx); err != nil {
		checks["mongo"] = "down"
		status = http.StatusServiceUnavailable
	} else {
		checks["mongo"] = "ok"
	}

	if s.edge.Ping(ctx) {
		checks["edge"] = "ok"
	} else {
		checks["edge"] = "down"
	}

	if status != http.StatusOK {
		body["status"] = "degraded"
	}
	writeJSON(w, status, body)
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

func bearerToken(r *http.Request) string {
	header := r.Header.Get("Authorization")
	if len(header) > 7 && strings.EqualFold(header[:7], "Bearer ") {
		return strings.TrimSpace(header[7:])
	}
	return ""
}

func (s *Server) requireUser(r *http.Request) (*auth.Claims, error) {
	token := bearerToken(r)
	if token == "" {
		return nil, auth.ErrUnauthorized
	}
	claims, err := s.verifier.Verify(r.Context(), token)
	if err != nil {
		return nil, auth.ErrUnauthorized
	}
	return claims, nil
}

// ---------------------------------------------------------------------------
// Party handlers
// ---------------------------------------------------------------------------

type createPartyRequest struct {
	Title      string  `json:"title"`
	MovieID    *string `json:"movieId"`
	ShowtimeID *string `json:"showtimeId"`
	Visibility string  `json:"visibility"`
	MaxGuests  int     `json:"maxGuests"`
	StartsAt   *string `json:"startsAt"`
}

func normalizeVisibility(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "private", "friends", "invite":
		return "invite"
	case "link", "unlisted":
		return "link"
	case "public", "open":
		return "public"
	default:
		// Unknown values fall back to the strictest private room rather
		// than violating the schema check or silently widening access.
		return "invite"
	}
}

func (s *Server) createParty(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to open a party.")
		return
	}

	var input createPartyRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "Request body was not valid JSON.")
		return
	}

	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" {
		input.Title = "Movie night"
	}
	if len([]rune(input.Title)) > 80 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_title", "A party title is at most 80 characters.")
		return
	}

	input.Visibility = normalizeVisibility(input.Visibility)

	var startsAt *time.Time
	if input.StartsAt != nil && *input.StartsAt != "" {
		parsed, err := time.Parse(time.RFC3339, *input.StartsAt)
		if err != nil {
			writeError(w, http.StatusUnprocessableEntity, "invalid_start", "startsAt must be an RFC3339 timestamp.")
			return
		}
		startsAt = &parsed
	}

	party, err := s.store.CreateParty(r.Context(), store.CreateInput{
		HostID:     claims.Subject,
		Title:      input.Title,
		MovieID:    input.MovieID,
		ShowtimeID: input.ShowtimeID,
		Visibility: input.Visibility,
		MaxGuests:  input.MaxGuests,
		StartsAt:   startsAt,
	})
	if err != nil {
		s.logger.Printf("[realtime] create party: %v", err)
		writeError(w, http.StatusBadRequest, "could_not_create", "The party could not be created.")
		return
	}

	s.mongo.RecordEvent(r.Context(), party.ID, "created", claims.Subject, map[string]any{"title": party.Title})
	writeJSON(w, http.StatusCreated, party)
}

func (s *Server) listParties(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to see your parties.")
		return
	}
	parties, err := s.store.ListMine(r.Context(), claims.Subject)
	if err != nil {
		s.logger.Printf("[realtime] list parties: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load your parties.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"parties": parties})
}

func (s *Server) getParty(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to open this party.")
		return
	}
	partyID := r.PathValue("id")

	role, err := s.store.Membership(r.Context(), partyID, claims.Subject)
	if err != nil {
		writeError(w, http.StatusForbidden, "not_member", "You are not on this party's guest list.")
		return
	}

	party, err := s.store.GetParty(r.Context(), partyID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "That party does not exist.")
		return
	}
	if err != nil {
		s.logger.Printf("[realtime] get party: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the party.")
		return
	}
	party.Role = role
	writeJSON(w, http.StatusOK, party)
}

func (s *Server) joinByCode(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to join a party.")
		return
	}

	var input struct {
		Code string `json:"code"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "Request body was not valid JSON.")
		return
	}
	code := strings.ToUpper(strings.TrimSpace(input.Code))
	if len(code) != 8 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_code", "Invite codes are eight characters.")
		return
	}

	party, err := s.store.FindByCode(r.Context(), code)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "No party is using that code.")
		return
	}
	if err != nil {
		s.logger.Printf("[realtime] find by code: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not look up that code.")
		return
	}

	party, err = s.store.Join(r.Context(), party.ID, claims.Subject)
	if err != nil {
		s.writeJoinError(w, err)
		return
	}
	s.mongo.RecordEvent(r.Context(), party.ID, "joined", claims.Subject, map[string]any{"via": "code"})
	s.mongo.RecordActivity(r.Context(), claims.Subject, "party_joined", claims.Subject, map[string]any{
		"partyId": party.ID, "title": party.Title,
	})
	writeJSON(w, http.StatusOK, party)
}

func (s *Server) joinParty(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to join a party.")
		return
	}
	party, err := s.store.Join(r.Context(), r.PathValue("id"), claims.Subject)
	if err != nil {
		s.writeJoinError(w, err)
		return
	}
	s.mongo.RecordEvent(r.Context(), party.ID, "joined", claims.Subject, map[string]any{"via": "id"})
	writeJSON(w, http.StatusOK, party)
}

func (s *Server) writeJoinError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "That party does not exist.")
	case errors.Is(err, store.ErrFull):
		writeError(w, http.StatusConflict, "party_full", "This party has no seats left.")
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "party_closed", "This party is no longer accepting guests.")
	default:
		s.logger.Printf("[realtime] join party: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not join the party.")
	}
}

func (s *Server) leaveParty(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in first.")
		return
	}
	if err := s.store.Leave(r.Context(), r.PathValue("id"), claims.Subject); err != nil {
		switch {
		case errors.Is(err, store.ErrForbidden):
			writeError(w, http.StatusForbidden, "host_cannot_leave", "The host cannot leave; end the party instead.")
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "not_found", "That party does not exist.")
		default:
			s.logger.Printf("[realtime] leave party: %v", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not leave the party.")
		}
		return
	}
	s.mongo.RecordEvent(r.Context(), r.PathValue("id"), "left", claims.Subject, map[string]any{"via": "rest"})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) setStatus(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in first.")
		return
	}

	var input struct {
		Status string `json:"status"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "Request body was not valid JSON.")
		return
	}

	switch input.Status {
	case "live", "ended", "cancelled":
	case "scheduled":
		writeError(w, http.StatusUnprocessableEntity, "invalid_status", "A party cannot go back to scheduled.")
		return
	default:
		writeError(w, http.StatusUnprocessableEntity, "invalid_status", "status must be live, ended or cancelled.")
		return
	}

	party, err := s.store.SetStatus(r.Context(), r.PathValue("id"), claims.Subject, input.Status)
	if errors.Is(err, store.ErrForbidden) {
		writeError(w, http.StatusForbidden, "not_host", "Only the host can change the party state.")
		return
	}
	if err != nil {
		s.writeJoinError(w, err)
		return
	}

	eventType := input.Status
	if eventType == "cancelled" {
		eventType = "ended"
	}
	s.mongo.RecordEvent(r.Context(), party.ID, eventType, claims.Subject, nil)
	writeJSON(w, http.StatusOK, party)
}

func (s *Server) extendParty(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in first.")
		return
	}

	var input struct {
		Hours int `json:"hours"`
	}
	if err := decodeJSONAllowEmpty(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", "Request body was not valid JSON.")
		return
	}
	if input.Hours == 0 {
		input.Hours = 24
	}
	if input.Hours < 1 || input.Hours > 72 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_hours", "Extend by 1 to 72 hours.")
		return
	}

	party, err := s.store.ExtendParty(r.Context(), r.PathValue("id"), claims.Subject, input.Hours)
	if errors.Is(err, store.ErrForbidden) {
		writeError(w, http.StatusForbidden, "not_host", "Only the host can extend the party.")
		return
	}
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "That party does not exist.")
		return
	}
	if err != nil {
		s.logger.Printf("[realtime] extend party: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not extend the party.")
		return
	}

	s.mongo.RecordEvent(r.Context(), party.ID, "extended", claims.Subject, map[string]any{"expiresAt": party.ExpiresAt})
	writeJSON(w, http.StatusOK, party)
}

func (s *Server) messages(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to read the transcript.")
		return
	}
	partyID := r.PathValue("id")
	if _, err := s.store.Membership(r.Context(), partyID, claims.Subject); err != nil {
		writeError(w, http.StatusForbidden, "not_member", "You are not on this party's guest list.")
		return
	}

	beforeSeq := parseIntQuery(r, "before", 0)
	limit := parseIntQuery(r, "limit", s.cfg.MessageLimit)
	messages, err := s.mongo.ChatPage(r.Context(), partyID, int64(beforeSeq), limit)
	if err != nil {
		s.logger.Printf("[realtime] chat page: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load the transcript.")
		return
	}

	nextBefore := 0
	if len(messages) > 0 {
		nextBefore = int(messages[len(messages)-1].Seq)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"messages":   messages,
		"nextBefore": nextBefore,
	})
}

func (s *Server) presence(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in first.")
		return
	}
	partyID := r.PathValue("id")
	if _, err := s.store.Membership(r.Context(), partyID, claims.Subject); err != nil {
		writeError(w, http.StatusForbidden, "not_member", "You are not on this party's guest list.")
		return
	}

	members, err := s.mongo.ListPresence(r.Context(), partyID)
	if err != nil {
		s.logger.Printf("[realtime] list presence: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load presence.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members})
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

func (s *Server) createInvite(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to invite someone.")
		return
	}
	partyID := r.PathValue("id")
	if _, err := s.store.Membership(r.Context(), partyID, claims.Subject); err != nil {
		writeError(w, http.StatusForbidden, "not_member", "You are not on this party's guest list.")
		return
	}

	var input struct {
		Email    *string `json:"email"`
		Label    *string `json:"label"`
		TTLHours int     `json:"ttlHours"`
	}
	_ = decodeJSONAllowEmpty(r, &input)

	ttl := 7 * 24 * time.Hour
	if input.TTLHours > 0 {
		if input.TTLHours > 24*30 {
			input.TTLHours = 24 * 30
		}
		ttl = time.Duration(input.TTLHours) * time.Hour
	}

	invite, err := s.store.CreateInvite(r.Context(), partyID, claims.Subject, input.Email, ttl)
	if err != nil {
		s.logger.Printf("[realtime] create invite: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not create an invitation.")
		return
	}

	// Best-effort mirror into the edge store so an invite page resolves without
	// waking this service. Postgres stays authoritative.
	_, _ = s.edge.Exec(r.Context(),
		`INSERT INTO invite_tokens (token, party_id, inviter_id, email, label, max_uses, uses, expires_at, created_at)
		 VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)
		 ON CONFLICT (token) DO UPDATE SET expires_at = excluded.expires_at`,
		invite.Token, invite.PartyID, invite.InviterID, input.Email, input.Label,
		invite.ExpiresAt.UnixMilli(), invite.CreatedAt.UnixMilli(),
	)

	writeJSON(w, http.StatusCreated, map[string]any{
		"invite": invite,
		"link":   fmt.Sprintf("/join/%s", invite.Token),
	})
}

func (s *Server) previewInvite(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(r.PathValue("token"))
	if token == "" {
		writeError(w, http.StatusNotFound, "not_found", "That invitation is not valid.")
		return
	}

	invite, err := s.store.ResolveInvite(r.Context(), token)
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", "That invitation has expired or been used.")
		return
	}

	party, err := s.store.GetParty(r.Context(), invite.PartyID)
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", "That party no longer exists.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"partyId":   party.ID,
		"title":     party.Title,
		"hostName":  party.HostName,
		"status":    party.Status,
		"movie":     party.Movie,
		"expiresAt": invite.ExpiresAt,
		"valid":     true,
	})
}

func (s *Server) acceptInvite(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to accept this invitation.")
		return
	}
	token := strings.TrimSpace(r.PathValue("token"))

	party, err := s.store.AcceptInvite(r.Context(), token, claims.Subject)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "not_found", "That invitation has expired or been used.")
		case errors.Is(err, store.ErrFull):
			writeError(w, http.StatusConflict, "party_full", "This party has no seats left.")
		default:
			s.logger.Printf("[realtime] accept invite: %v", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not accept the invitation.")
		}
		return
	}

	_, _ = s.edge.Exec(r.Context(),
		`UPDATE invite_tokens SET uses = uses + 1, revoked_at = ? WHERE token = ?`,
		time.Now().UnixMilli(), token)
	s.mongo.RecordEvent(r.Context(), party.ID, "joined", claims.Subject, map[string]any{"via": "invite"})
	s.mongo.RecordActivity(r.Context(), claims.Subject, "party_joined", claims.Subject, map[string]any{
		"partyId": party.ID, "title": party.Title,
	})
	writeJSON(w, http.StatusOK, party)
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

func (s *Server) activity(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to see your activity.")
		return
	}
	limit := parseIntQuery(r, "limit", 30)
	acts, err := s.mongo.ListActivity(r.Context(), claims.Subject, limit)
	if err != nil {
		s.logger.Printf("[realtime] list activity: %v", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not load your activity.")
		return
	}

	// Shape the documents to match the shared wire contract (kind/createdAt).
	items := make([]map[string]any, 0, len(acts))
	for _, a := range acts {
		data := a.Data
		if data == nil {
			data = map[string]any{}
		}
		items = append(items, map[string]any{
			"id":        a.ID,
			"userId":    a.UserID,
			"kind":      a.Type,
			"type":      a.Type,
			"data":      data,
			"createdAt": a.At,
			"at":        a.At,
		})
	}

	// The wire contract calls this field `items`; `activity` is kept for
	// backwards compatibility with earlier consumers. Both carry the same list.
	// Item-level `kind`/`createdAt` carry `type`/`at` aliases for older readers.
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "activity": items})
}

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------

func (s *Server) socket(w http.ResponseWriter, r *http.Request) {
	token := bearerToken(r)
	if token == "" {
		token = strings.TrimSpace(r.URL.Query().Get("access_token"))
	}
	if token == "" {
		token = strings.TrimSpace(r.URL.Query().Get("token"))
	}

	claims, err := s.verifier.Verify(r.Context(), token)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to join the room.")
		return
	}

	partyID := r.PathValue("id")
	if _, err := s.store.Membership(r.Context(), partyID, claims.Subject); err != nil {
		writeError(w, http.StatusForbidden, "not_member", "You are not on this party's guest list.")
		return
	}
	// Reading the party applies the 24-hour expiry, so an expired room cannot
	// accept new sockets.
	if party, err := s.store.GetParty(r.Context(), partyID); err != nil || party.Status == "ended" || party.Status == "cancelled" {
		writeError(w, http.StatusConflict, "party_closed", "This party has ended.")
		return
	}

	displayName := claims.Name
	if displayName == "" {
		displayName = claims.Handle
	}

	s.hub.ServeWS(w, r, partyID, hub.Identity{
		UserID:      claims.Subject,
		Handle:      claims.Handle,
		DisplayName: displayName,
	})
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

func decodeJSON(r *http.Request, target any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	return nil
}

// decodeJSONAllowEmpty tolerates a missing body, which is common for actions
// that take no input but are still POSTs.
func decodeJSONAllowEmpty(r *http.Request, target any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	if err := decoder.Decode(target); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return err
	}
	return nil
}

func parseIntQuery(r *http.Request, key string, fallback int) int {
	raw := strings.TrimSpace(r.URL.Query().Get(key))
	if raw == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil || parsed < 0 {
		return fallback
	}
	return parsed
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}
