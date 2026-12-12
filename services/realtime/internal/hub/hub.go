// Package hub owns the live side of a watch party: the WebSocket connections,
// the fan-out of chat and presence, and the write path into MongoDB.
//
// Postgres (via internal/store) decides who is allowed in a room. This package
// never makes that decision itself: the HTTP layer authenticates the caller and
// checks membership before a connection is handed over.
package hub

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"virtualcinema/realtime/internal/store"
)

// Identity is who the socket belongs to. It is resolved from the access token
// before the upgrade.
type Identity struct {
	UserID      string
	Handle      string
	DisplayName string
}

// Inbound is the message shape a browser sends.
type Inbound struct {
	Type            string         `json:"type"`
	Body            string         `json:"body,omitempty"`
	State           string         `json:"state,omitempty"`
	Emoji           string         `json:"emoji,omitempty"`
	Gift            *store.GiftRef `json:"gift,omitempty"`
	PositionSeconds float64        `json:"positionSeconds,omitempty"`
	Playing         *bool          `json:"playing,omitempty"`
}

// Hub routes messages between members of the same party.
type Hub struct {
	Store          *store.Store
	Mongo          *store.Mongo
	Log            *log.Logger
	MaxMessageLen  int
	AllowedOrigins []string

	mu    sync.RWMutex
	rooms map[string]*room
}

// New builds an empty hub.
func New(pg *store.Store, mongo *store.Mongo, logger *log.Logger, maxMessageLen int, allowedOrigins []string) *Hub {
	if maxMessageLen <= 0 {
		maxMessageLen = 2000
	}
	return &Hub{
		Store:          pg,
		Mongo:          mongo,
		Log:            logger,
		MaxMessageLen:  maxMessageLen,
		AllowedOrigins: allowedOrigins,
		rooms:          make(map[string]*room),
	}
}

type room struct {
	id      string
	mu      sync.RWMutex
	clients map[*Client]struct{}
}

func (r *room) snapshot() []*Client {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]*Client, 0, len(r.clients))
	for client := range r.clients {
		out = append(out, client)
	}
	return out
}

// Client is one WebSocket connection.
type Client struct {
	hub     *Hub
	conn    *websocket.Conn
	partyID string
	me      Identity

	out  chan []byte
	once sync.Once
	done chan struct{}
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	// Origin is checked explicitly in ServeWS so we can honour the configured
	// allow-list rather than accepting everything.
	CheckOrigin: func(*http.Request) bool { return true },
}

// ServeWS upgrades the request and runs the connection until it closes. The
// caller has already authenticated the user and verified party membership.
func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request, partyID string, me Identity) {
	origin := r.Header.Get("Origin")
	if !h.originAllowed(origin) {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		// Upgrade already wrote an error response.
		h.Log.Printf("[realtime] upgrade failed: %v", err)
		return
	}

	client := &Client{
		hub:     h,
		conn:    conn,
		partyID: partyID,
		me:      me,
		out:     make(chan []byte, 64),
		done:    make(chan struct{}),
	}

	h.joinRoom(client)
	go client.writePump()
	client.readPump()
}

func (h *Hub) originAllowed(origin string) bool {
	if origin == "" {
		// Non-browser clients (tests, CLI) do not send Origin.
		return true
	}
	for _, allowed := range h.AllowedOrigins {
		if allowed == "*" || strings.EqualFold(allowed, origin) {
			return true
		}
	}
	return false
}

func (h *Hub) roomFor(partyID string) *room {
	h.mu.Lock()
	defer h.mu.Unlock()
	existing, ok := h.rooms[partyID]
	if !ok {
		existing = &room{id: partyID, clients: make(map[*Client]struct{})}
		h.rooms[partyID] = existing
	}
	return existing
}

func (h *Hub) joinRoom(client *Client) {
	room := h.roomFor(client.partyID)
	room.mu.Lock()
	room.clients[client] = struct{}{}
	room.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	presence := store.Presence{
		PartyID:     client.partyID,
		UserID:      client.me.UserID,
		DisplayName: client.me.DisplayName,
		State:       "here",
	}
	_ = h.Mongo.SetPresence(ctx, presence)
	h.Mongo.RecordEvent(ctx, client.partyID, "joined", client.me.UserID, map[string]any{
		"handle": client.me.Handle,
	})

	// Greet the newcomer with the room, the current roster and the transcript
	// cursor so the client can replay without a second request.
	party, err := h.Store.GetParty(ctx, client.partyID)
	if err == nil {
		client.enqueue(map[string]any{"type": "ready", "party": party})
	}
	if roster, err := h.Mongo.ListPresence(ctx, client.partyID); err == nil {
		client.enqueue(map[string]any{"type": "presence", "event": "snapshot", "members": roster})
	} else {
		client.enqueue(map[string]any{"type": "presence", "event": "snapshot", "members": []store.Presence{}})
	}
	if seq, err := h.Mongo.LastSeq(ctx, client.partyID); err == nil {
		client.enqueue(map[string]any{"type": "cursor", "seq": seq})
	}

	room.broadcast(map[string]any{
		"type":   "presence",
		"event":  "join",
		"member": presence,
	}, client)
}

func (h *Hub) leaveRoom(client *Client) {
	room := h.roomFor(client.partyID)
	room.mu.Lock()
	delete(room.clients, client)
	empty := len(room.clients) == 0
	room.mu.Unlock()

	if empty {
		h.mu.Lock()
		delete(h.rooms, client.partyID)
		h.mu.Unlock()
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = h.Mongo.ClearPresence(ctx, client.partyID, client.me.UserID)
	h.Mongo.RecordEvent(ctx, client.partyID, "left", client.me.UserID, map[string]any{
		"handle": client.me.Handle,
	})

	room.broadcast(map[string]any{
		"type":   "presence",
		"event":  "leave",
		"member": store.Presence{PartyID: client.partyID, UserID: client.me.UserID, State: "away"},
	}, client)
}

func (r *room) broadcast(payload any, except *Client) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return
	}
	for _, client := range r.snapshot() {
		if client == except {
			continue
		}
		client.enqueueBytes(encoded)
	}
}

func (c *Client) enqueue(payload any) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return
	}
	c.enqueueBytes(encoded)
}

func (c *Client) enqueueBytes(payload []byte) {
	select {
	case c.out <- payload:
	case <-c.done:
	default:
		// A client that cannot keep up is disconnected rather than allowed to
		// stall the whole room.
		c.close()
	}
}

func (c *Client) close() {
	c.once.Do(func() {
		close(c.done)
		_ = c.conn.Close()
	})
}

func (c *Client) writePump() {
	ticker := time.NewTicker(30 * time.Second)
	defer func() {
		ticker.Stop()
		c.close()
	}()

	for {
		select {
		case payload := <-c.out:
			_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.conn.WriteMessage(websocket.TextMessage, payload); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		case <-c.done:
			return
		}
	}
}

func (c *Client) readPump() {
	defer func() {
		c.hub.leaveRoom(c)
		c.close()
	}()

	c.conn.SetReadLimit(16 * 1024)
	_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
	})

	for {
		_, raw, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseNormalClosure, websocket.CloseGoingAway) {
				c.hub.Log.Printf("[realtime] read error: %v", err)
			}
			return
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		c.handle(raw)
	}
}

func (c *Client) handle(raw []byte) {
	var inbound Inbound
	if err := json.Unmarshal(raw, &inbound); err != nil {
		c.enqueue(map[string]any{"type": "error", "code": "bad_json", "error": "Message was not valid JSON."})
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	switch inbound.Type {
	case "chat":
		c.handleChat(ctx, inbound)
	case "gift":
		c.handleGift(ctx, inbound)
	case "typing", "presence":
		c.handlePresence(ctx, inbound)
	case "reaction":
		c.handleReaction(inbound)
	case "playback":
		c.handlePlayback(ctx, inbound)
	case "ping":
		c.enqueue(map[string]any{"type": "pong", "at": time.Now().UTC()})
	default:
		c.enqueue(map[string]any{"type": "error", "code": "unknown_type", "error": "Unknown message type."})
	}
}

func (c *Client) handleChat(ctx context.Context, inbound Inbound) {
	body := strings.TrimSpace(inbound.Body)
	if body == "" {
		c.enqueue(map[string]any{"type": "error", "code": "empty_message", "error": "Message cannot be empty."})
		return
	}
	if len(body) > c.hub.MaxMessageLen {
		c.enqueue(map[string]any{
			"type":  "error",
			"code":  "too_long",
			"error": "Message is longer than the room allows.",
		})
		return
	}

	message, err := c.hub.Mongo.AppendChat(ctx, store.ChatMessage{
		PartyID:    c.partyID,
		AuthorID:   c.me.UserID,
		AuthorName: c.me.DisplayName,
		Body:       body,
		Kind:       "text",
	})
	if err != nil {
		c.hub.Log.Printf("[realtime] persist chat: %v", err)
		c.enqueue(map[string]any{"type": "error", "code": "store_failed", "error": "Could not save the message."})
		return
	}

	c.hub.roomFor(c.partyID).broadcast(map[string]any{"type": "chat", "message": message}, nil)
	c.hub.Store.TouchMember(ctx, c.partyID, c.me.UserID)
}

func (c *Client) handleGift(ctx context.Context, inbound Inbound) {
	if inbound.Gift == nil || inbound.Gift.Name == "" {
		c.enqueue(map[string]any{"type": "error", "code": "bad_gift", "error": "Gift details are missing."})
		return
	}
	body := strings.TrimSpace(inbound.Body)
	if body == "" {
		body = "sent " + inbound.Gift.Name
	}
	if len(body) > 280 {
		body = body[:280]
	}

	message, err := c.hub.Mongo.AppendChat(ctx, store.ChatMessage{
		PartyID:    c.partyID,
		AuthorID:   c.me.UserID,
		AuthorName: c.me.DisplayName,
		Body:       body,
		Kind:       "gift",
		Gift:       inbound.Gift,
	})
	if err != nil {
		c.hub.Log.Printf("[realtime] persist gift: %v", err)
		c.enqueue(map[string]any{"type": "error", "code": "store_failed", "error": "Could not save the gift."})
		return
	}

	c.hub.roomFor(c.partyID).broadcast(map[string]any{"type": "chat", "message": message}, nil)
	c.hub.Mongo.RecordEvent(ctx, c.partyID, "gift_sent", c.me.UserID, map[string]any{
		"sku": inbound.Gift.SKU,
	})
}

func (c *Client) handlePresence(ctx context.Context, inbound Inbound) {
	state := inbound.State
	switch state {
	case "here", "away", "typing":
	default:
		state = "here"
	}

	presence := store.Presence{
		PartyID:     c.partyID,
		UserID:      c.me.UserID,
		DisplayName: c.me.DisplayName,
		State:       state,
	}
	if err := c.hub.Mongo.SetPresence(ctx, presence); err != nil {
		c.hub.Log.Printf("[realtime] presence: %v", err)
	}

	c.hub.roomFor(c.partyID).broadcast(map[string]any{
		"type":   "presence",
		"event":  "update",
		"member": presence,
	}, c)
}

func (c *Client) handleReaction(inbound Inbound) {
	emoji := strings.TrimSpace(inbound.Emoji)
	if emoji == "" || len([]rune(emoji)) > 8 {
		c.enqueue(map[string]any{"type": "error", "code": "bad_reaction", "error": "Unsupported reaction."})
		return
	}
	c.hub.roomFor(c.partyID).broadcast(map[string]any{
		"type":   "reaction",
		"userId": c.me.UserID,
		"handle": c.me.Handle,
		"emoji":  emoji,
		"at":     time.Now().UTC(),
	}, nil)
}

func (c *Client) handlePlayback(ctx context.Context, inbound Inbound) {
	role, err := c.hub.Store.Membership(ctx, c.partyID, c.me.UserID)
	if err != nil {
		c.enqueue(map[string]any{"type": "error", "code": "not_member", "error": "You are not in this party."})
		return
	}
	// Only the host drives the shared transport; everyone else follows.
	if role != "host" && role != "cohost" {
		c.enqueue(map[string]any{"type": "error", "code": "not_host", "error": "Only the host controls playback."})
		return
	}

	playing := inbound.Playing != nil && *inbound.Playing
	c.hub.roomFor(c.partyID).broadcast(map[string]any{
		"type":            "playback",
		"positionSeconds": inbound.PositionSeconds,
		"playing":         playing,
		"userId":          c.me.UserID,
		"at":              time.Now().UTC(),
	}, nil)
	c.hub.Mongo.RecordEvent(ctx, c.partyID, "playback", c.me.UserID, map[string]any{
		"positionSeconds": inbound.PositionSeconds,
		"playing":         playing,
	})
}

// Online returns the members currently connected to a party on this instance.
func (h *Hub) Online(partyID string) []store.Presence {
	h.mu.RLock()
	room, ok := h.rooms[partyID]
	h.mu.RUnlock()
	if !ok {
		return []store.Presence{}
	}
	clients := room.snapshot()
	out := make([]store.Presence, 0, len(clients))
	for _, client := range clients {
		out = append(out, store.Presence{
			PartyID:     client.partyID,
			UserID:      client.me.UserID,
			DisplayName: client.me.DisplayName,
			State:       "here",
			At:          time.Now().UTC(),
		})
	}
	return out
}

// ErrNoRoom is returned when a broadcast targets a party with no local clients.
var ErrNoRoom = errors.New("hub: no local room")
