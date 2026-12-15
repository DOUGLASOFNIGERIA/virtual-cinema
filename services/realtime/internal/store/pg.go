// Package store holds the durable side of the realtime service.
//
// Postgres owns party definitions and membership; MongoDB owns chat, presence
// and activity. This file is the Postgres half.
package store

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Errors callers branch on.
var (
	ErrNotFound  = errors.New("store: not found")
	ErrConflict  = errors.New("store: conflict")
	ErrForbidden = errors.New("store: forbidden")
	ErrFull      = errors.New("store: party is full")
)

// inviteAlphabet drops the characters that are easy to confuse in a code
// someone might read aloud or type from a screenshot.
const inviteAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// MovieRef is the card the party screen shows for the film being watched.
type MovieRef struct {
	ID             string `json:"id"`
	Slug           string `json:"slug"`
	Title          string `json:"title"`
	RuntimeMinutes int    `json:"runtimeMinutes"`
	AgeRating      string `json:"ageRating"`
	AccentHex      string `json:"accentHex"`
	PosterKey      string `json:"posterKey,omitempty"`
	IsFeatured     bool   `json:"isFeatured"`
	StreamURL      string `json:"streamUrl,omitempty"`
}

// Member is one person on the roster.
type Member struct {
	UserID      string    `json:"userId"`
	Handle      string    `json:"handle"`
	DisplayName string    `json:"displayName"`
	Role        string    `json:"role"`
	JoinedAt    time.Time `json:"joinedAt"`
	LastSeenAt  time.Time `json:"lastSeenAt"`
}

// Party is the room, its film and its roster.
type Party struct {
	ID          string     `json:"id"`
	Title       string     `json:"title"`
	InviteCode  string     `json:"inviteCode"`
	Visibility  string     `json:"visibility"`
	Status      string     `json:"status"`
	MaxGuests   int        `json:"maxGuests"`
	HostID      string     `json:"hostId"`
	HostName    string     `json:"hostName,omitempty"`
	Movie       *MovieRef  `json:"movie,omitempty"`
	ShowtimeID  *string    `json:"showtimeId,omitempty"`
	StartsAt    *time.Time `json:"startsAt,omitempty"`
	EndedAt     *time.Time `json:"endedAt,omitempty"`
	ExpiresAt   time.Time  `json:"expiresAt"`
	CreatedAt   time.Time  `json:"createdAt"`
	Role        string     `json:"role,omitempty"`
	MemberCount int        `json:"memberCount"`
	Members     []Member   `json:"members,omitempty"`
}

// CreateInput is what a host supplies when opening a room.
type CreateInput struct {
	HostID     string
	Title      string
	MovieID    *string
	ShowtimeID *string
	Visibility string
	MaxGuests  int
	StartsAt   *time.Time
}

// Invite is a pending invitation.
type Invite struct {
	Token     string    `json:"token"`
	PartyID   string    `json:"partyId"`
	InviterID string    `json:"inviterId"`
	Email     *string   `json:"email,omitempty"`
	Label     *string   `json:"label,omitempty"`
	MaxUses   int       `json:"maxUses"`
	Uses      int       `json:"uses"`
	ExpiresAt time.Time `json:"expiresAt"`
	CreatedAt time.Time `json:"createdAt"`
}

// Store is the Postgres-backed repository.
type Store struct {
	pool *pgxpool.Pool
}

// Open connects to Postgres and verifies the connection.
func Open(ctx context.Context, url string) (*Store, error) {
	// A watch party is long-lived but not chatty: a small, explicit pool keeps
	// the service well inside the database's connection budget even when the
	// process is restarted many times during development.
	poolConfig, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("store: parse database url: %w", err)
	}
	poolConfig.MaxConns = 10
	poolConfig.MinConns = 1
	poolConfig.MaxConnIdleTime = 5 * time.Minute
	poolConfig.MaxConnLifetime = 30 * time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("store: connect: %w", err)
	}
	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("store: ping: %w", err)
	}
	return &Store{pool: pool}, nil
}

// Close releases the pool.
func (s *Store) Close() { s.pool.Close() }

// Ping checks the database is reachable.
func (s *Store) Ping(ctx context.Context) error {
	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return s.pool.Ping(pingCtx)
}

func newInviteCode() (string, error) {
	buf := make([]byte, 8)
	limit := big.NewInt(int64(len(inviteAlphabet)))
	for i := range buf {
		n, err := rand.Int(rand.Reader, limit)
		if err != nil {
			return "", err
		}
		buf[i] = inviteAlphabet[n.Int64()]
	}
	return string(buf), nil
}

// NewToken returns a URL-safe invitation token.
func NewToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
	out := make([]byte, len(buf))
	for i, b := range buf {
		out[i] = alphabet[int(b)%len(alphabet)]
	}
	return string(out), nil
}

// CreateParty opens a room and makes the creator its host.
func (s *Store) CreateParty(ctx context.Context, input CreateInput) (*Party, error) {
	visibility := input.Visibility
	if visibility == "" {
		visibility = "invite"
	}
	maxGuests := input.MaxGuests
	if maxGuests == 0 {
		maxGuests = 8
	}

	var party *Party
	var lastErr error

	// A code collision is rare but possible; retry rather than fail the host.
	for attempt := 0; attempt < 5; attempt++ {
		code, err := newInviteCode()
		if err != nil {
			return nil, fmt.Errorf("store: generate invite code: %w", err)
		}

		tx, err := s.pool.Begin(ctx)
		if err != nil {
			return nil, err
		}

		party, err = s.createPartyTx(ctx, tx, input, code, visibility, maxGuests)
		if err != nil {
			_ = tx.Rollback(ctx)
			if isUniqueViolation(err) {
				lastErr = err
				continue
			}
			return nil, err
		}

		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
		return party, nil
	}

	return nil, fmt.Errorf("store: could not allocate an invite code: %w", lastErr)
}

func (s *Store) createPartyTx(
	ctx context.Context, tx pgx.Tx, input CreateInput, code, visibility string, maxGuests int,
) (*Party, error) {
	var party Party
	err := tx.QueryRow(ctx, `
		INSERT INTO parties (host_id, movie_id, showtime_id, title, invite_code, visibility, max_guests, starts_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id, title, invite_code, visibility, status, max_guests,
		          host_id, showtime_id, starts_at, ended_at, expires_at, created_at`,
		input.HostID, input.MovieID, input.ShowtimeID, input.Title, code, visibility, maxGuests, input.StartsAt,
	).Scan(
		&party.ID, &party.Title, &party.InviteCode, &party.Visibility, &party.Status, &party.MaxGuests,
		&party.HostID, &party.ShowtimeID, &party.StartsAt, &party.EndedAt, &party.ExpiresAt, &party.CreatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("store: insert party: %w", err)
	}

	if _, err := tx.Exec(ctx,
		`INSERT INTO party_members (party_id, user_id, role) VALUES ($1, $2, 'host')`,
		party.ID, input.HostID,
	); err != nil {
		return nil, fmt.Errorf("store: insert host membership: %w", err)
	}

	party.Role = "host"
	party.MemberCount = 1
	return &party, nil
}

// GetParty loads a room, its roster and its film.
func (s *Store) GetParty(ctx context.Context, partyID string) (*Party, error) {
	var party Party
	err := s.pool.QueryRow(ctx, `
		SELECT p.id, p.title, p.invite_code, p.visibility, p.status, p.max_guests,
		       p.host_id, coalesce(u.display_name, ''), p.showtime_id, p.starts_at,
		       p.ended_at, p.expires_at, p.created_at
		  FROM parties p
		  JOIN users u ON u.id = p.host_id
		 WHERE p.id = $1`,
		partyID,
	).Scan(
		&party.ID, &party.Title, &party.InviteCode, &party.Visibility, &party.Status, &party.MaxGuests,
		&party.HostID, &party.HostName, &party.ShowtimeID, &party.StartsAt, &party.EndedAt, &party.ExpiresAt, &party.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("store: load party: %w", err)
	}

	party.Status, party.EndedAt = s.expireIfDue(ctx, party.ID, party.Status, party.EndedAt, party.ExpiresAt)

	members, err := s.members(ctx, party.ID)
	if err != nil {
		return nil, err
	}
	party.Members = members
	party.MemberCount = len(members)

	movie, err := s.partyMovie(ctx, party.ID)
	if err != nil {
		return nil, err
	}
	party.Movie = movie

	return &party, nil
}

func (s *Store) partyMovie(ctx context.Context, partyID string) (*MovieRef, error) {
	var movie MovieRef
	var posterKey *string
	var streamURL *string
	err := s.pool.QueryRow(ctx, `
		SELECT m.id, m.slug, m.title, m.runtime_minutes, m.age_rating, m.accent_hex, m.poster_key, m.is_featured, m.stream_url
		  FROM parties p
		  JOIN movies m ON m.id = p.movie_id
		 WHERE p.id = $1`,
		partyID,
	).Scan(&movie.ID, &movie.Slug, &movie.Title, &movie.RuntimeMinutes,
		&movie.AgeRating, &movie.AccentHex, &posterKey, &movie.IsFeatured, &streamURL)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: load party film: %w", err)
	}
	if posterKey != nil {
		movie.PosterKey = *posterKey
	}
	if streamURL != nil {
		movie.StreamURL = *streamURL
	}
	return &movie, nil
}

func (s *Store) members(ctx context.Context, partyID string) ([]Member, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT m.user_id, u.handle, u.display_name, m.role, m.joined_at, m.last_seen_at
		  FROM party_members m
		  JOIN users u ON u.id = m.user_id
		 WHERE m.party_id = $1
		 ORDER BY CASE m.role WHEN 'host' THEN 0 WHEN 'cohost' THEN 1 ELSE 2 END, m.joined_at`,
		partyID,
	)
	if err != nil {
		return nil, fmt.Errorf("store: load members: %w", err)
	}
	defer rows.Close()

	members := make([]Member, 0, 8)
	for rows.Next() {
		var member Member
		if err := rows.Scan(&member.UserID, &member.Handle, &member.DisplayName, &member.Role,
			&member.JoinedAt, &member.LastSeenAt); err != nil {
			return nil, err
		}
		members = append(members, member)
	}
	return members, rows.Err()
}

// ListMine returns every party the user hosts or belongs to, newest first.
func (s *Store) ListMine(ctx context.Context, userID string) ([]Party, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT p.id, p.title, p.invite_code, p.visibility, p.status, p.max_guests,
		       p.host_id, coalesce(host.display_name, ''), p.showtime_id,
		       p.starts_at, p.ended_at, p.expires_at, p.created_at, me.role,
		       (SELECT count(*) FROM party_members pm WHERE pm.party_id = p.id)
		  FROM parties p
		  JOIN party_members me ON me.party_id = p.id AND me.user_id = $1
		  JOIN users host ON host.id = p.host_id
		 ORDER BY p.created_at DESC
		 LIMIT 100`,
		userID,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list parties: %w", err)
	}
	defer rows.Close()

	parties := make([]Party, 0, 8)
	for rows.Next() {
		var party Party
		if err := rows.Scan(
			&party.ID, &party.Title, &party.InviteCode, &party.Visibility, &party.Status, &party.MaxGuests,
			&party.HostID, &party.HostName, &party.ShowtimeID, &party.StartsAt, &party.EndedAt,
			&party.ExpiresAt, &party.CreatedAt, &party.Role, &party.MemberCount,
		); err != nil {
			return nil, err
		}
		party.Status, party.EndedAt = s.expireIfDue(ctx, party.ID, party.Status, party.EndedAt, party.ExpiresAt)
		parties = append(parties, party)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	for i := range parties {
		movie, err := s.partyMovie(ctx, parties[i].ID)
		if err != nil {
			return nil, err
		}
		parties[i].Movie = movie
	}
	return parties, nil
}

// expireIfDue ends a party whose 24-hour window (or extension) has elapsed.
// It runs lazily on read so no scheduler is needed.
func (s *Store) expireIfDue(ctx context.Context, partyID, status string, endedAt *time.Time, expiresAt time.Time) (string, *time.Time) {
	if status == "ended" || status == "cancelled" || expiresAt.IsZero() || expiresAt.After(time.Now()) {
		return status, endedAt
	}
	now := time.Now()
	tag, err := s.pool.Exec(ctx, `
		UPDATE parties SET status = 'ended', ended_at = now()
		 WHERE id = $1 AND status IN ('scheduled', 'live')`, partyID)
	if err != nil {
		return status, endedAt
	}
	if tag.RowsAffected() > 0 {
		return "ended", &now
	}
	var current string
	var currentEnded *time.Time
	if err := s.pool.QueryRow(ctx, `SELECT status, ended_at FROM parties WHERE id = $1`, partyID).Scan(&current, &currentEnded); err == nil {
		return current, currentEnded
	}
	return status, endedAt
}

// ExtendParty pushes the expiry out for the host. The window restarts from the
// later of the current expiry and now, so extending never shortens a room.
func (s *Store) ExtendParty(ctx context.Context, partyID, hostID string, hours int) (*Party, error) {
	if hours <= 0 {
		hours = 24
	}
	if hours > 72 {
		hours = 72
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE parties
		   SET expires_at = greatest(expires_at, now()) + make_interval(hours => $3)
		 WHERE id = $1 AND host_id = $2 AND status IN ('scheduled', 'live')`,
		partyID, hostID, hours)
	if err != nil {
		return nil, fmt.Errorf("store: extend party: %w", err)
	}
	if tag.RowsAffected() == 0 {
		var exists bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM parties WHERE id = $1)`, partyID).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("%w: only the host can extend a live party", ErrForbidden)
	}
	return s.GetParty(ctx, partyID)
}

// Membership reports the user's role, or ErrForbidden when they are not on the roster.
func (s *Store) Membership(ctx context.Context, partyID, userID string) (string, error) {
	var role string
	err := s.pool.QueryRow(ctx,
		`SELECT role FROM party_members WHERE party_id = $1 AND user_id = $2`,
		partyID, userID,
	).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrForbidden
	}
	if err != nil {
		return "", fmt.Errorf("store: membership: %w", err)
	}
	return role, nil
}

// FindByCode resolves an invite code to a party.
func (s *Store) FindByCode(ctx context.Context, code string) (*Party, error) {
	var partyID string
	err := s.pool.QueryRow(ctx,
		`SELECT id FROM parties WHERE invite_code = upper($1)`,
		strings.TrimSpace(code),
	).Scan(&partyID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("store: find party by code: %w", err)
	}
	return s.GetParty(ctx, partyID)
}

// Join adds a user to the roster. Rejoining is idempotent.
func (s *Store) Join(ctx context.Context, partyID, userID string) (*Party, error) {
	party, err := s.GetParty(ctx, partyID)
	if err != nil {
		return nil, err
	}
	if party.Status == "ended" || party.Status == "cancelled" {
		return nil, fmt.Errorf("%w: party is %s", ErrConflict, party.Status)
	}

	tag, err := s.pool.Exec(ctx, `
		INSERT INTO party_members (party_id, user_id, role)
		VALUES ($1, $2, 'guest')
		ON CONFLICT (party_id, user_id) DO NOTHING`,
		partyID, userID,
	)
	if err != nil {
		if isCapacityError(err) {
			return nil, ErrFull
		}
		return nil, fmt.Errorf("store: join party: %w", err)
	}
	_ = tag

	return s.GetParty(ctx, partyID)
}

// Leave removes a user from the roster. The host cannot leave their own party.
func (s *Store) Leave(ctx context.Context, partyID, userID string) error {
	role, err := s.Membership(ctx, partyID, userID)
	if err != nil {
		return err
	}
	if role == "host" {
		return fmt.Errorf("%w: the host cannot leave; end the party instead", ErrForbidden)
	}
	_, err = s.pool.Exec(ctx,
		`DELETE FROM party_members WHERE party_id = $1 AND user_id = $2`, partyID, userID)
	if err != nil {
		return fmt.Errorf("store: leave party: %w", err)
	}
	return nil
}

// SetStatus transitions a party. Only the host may do so.
func (s *Store) SetStatus(ctx context.Context, partyID, hostID, status string) (*Party, error) {
	tag, err := s.pool.Exec(ctx, `
		UPDATE parties
		   SET status = $3,
		       ended_at = CASE WHEN $3 = 'ended' THEN now() ELSE ended_at END
		 WHERE id = $1 AND host_id = $2`,
		partyID, hostID, status,
	)
	if err != nil {
		return nil, fmt.Errorf("store: set status: %w", err)
	}
	if tag.RowsAffected() == 0 {
		// Either the party does not exist or this user is not the host.
		if _, err := s.GetParty(ctx, partyID); err != nil {
			return nil, err
		}
		return nil, ErrForbidden
	}
	return s.GetParty(ctx, partyID)
}

// TouchMember records the last time a member was seen.
func (s *Store) TouchMember(ctx context.Context, partyID, userID string) {
	_, _ = s.pool.Exec(ctx,
		`UPDATE party_members SET last_seen_at = now() WHERE party_id = $1 AND user_id = $2`,
		partyID, userID)
}

// CreateInvite records an invitation and returns it.
//
// Postgres stores the durable, single-use invitation. The edge copy (written by
// the HTTP layer) carries the optional label and a multi-use budget so the
// invite page can resolve without waking this service.
func (s *Store) CreateInvite(
	ctx context.Context, partyID, inviterID string, email *string, ttl time.Duration,
) (*Invite, error) {
	if ttl <= 0 {
		ttl = 7 * 24 * time.Hour
	}

	token, err := NewToken()
	if err != nil {
		return nil, fmt.Errorf("store: generate token: %w", err)
	}

	invite := &Invite{
		Token:     token,
		PartyID:   partyID,
		InviterID: inviterID,
		Email:     email,
		MaxUses:   1,
	}
	err = s.pool.QueryRow(ctx, `
		INSERT INTO party_invites (party_id, inviter_id, email, token, expires_at)
		VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
		RETURNING expires_at, created_at`,
		partyID, inviterID, email, token, ttl.Seconds(),
	).Scan(&invite.ExpiresAt, &invite.CreatedAt)
	if err != nil {
		return nil, fmt.Errorf("store: create invite: %w", err)
	}
	return invite, nil
}

// ResolveInvite looks up a token that has not been revoked, accepted or expired.
func (s *Store) ResolveInvite(ctx context.Context, token string) (*Invite, error) {
	var invite Invite
	var acceptedAt, revokedAt *time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT token, party_id, inviter_id, email, expires_at, created_at, accepted_at, revoked_at
		  FROM party_invites
		 WHERE token = $1`,
		token,
	).Scan(&invite.Token, &invite.PartyID, &invite.InviterID, &invite.Email,
		&invite.ExpiresAt, &invite.CreatedAt, &acceptedAt, &revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("store: resolve invite: %w", err)
	}
	if revokedAt != nil || acceptedAt != nil {
		return nil, ErrNotFound
	}
	if time.Now().After(invite.ExpiresAt) {
		return nil, ErrNotFound
	}
	return &invite, nil
}

// AcceptInvite marks an invitation used and returns the party it points at.
func (s *Store) AcceptInvite(ctx context.Context, token, userID string) (*Party, error) {
	invite, err := s.ResolveInvite(ctx, token)
	if err != nil {
		return nil, err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		UPDATE party_invites
		   SET accepted_by = $2, accepted_at = now()
		 WHERE token = $1 AND accepted_at IS NULL`,
		token, userID,
	)
	if err != nil {
		return nil, fmt.Errorf("store: accept invite: %w", err)
	}
	_ = tag

	if _, err := tx.Exec(ctx, `
		INSERT INTO party_members (party_id, user_id, role)
		VALUES ($1, $2, 'guest')
		ON CONFLICT (party_id, user_id) DO NOTHING`,
		invite.PartyID, userID,
	); err != nil {
		if isCapacityError(err) {
			return nil, ErrFull
		}
		return nil, fmt.Errorf("store: accept invite membership: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return s.GetParty(ctx, invite.PartyID)
}

// PartyIDsForUser is used by the hub to address a user across their rooms.
func (s *Store) PartyIDsForUser(ctx context.Context, userID string) ([]string, error) {
	rows, err := s.pool.Query(ctx, `SELECT party_id FROM party_members WHERE user_id = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == "23505"
	}
	return false
}

func isCapacityError(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == "54000" || strings.Contains(pgErr.Message, "is full")
	}
	return false
}
