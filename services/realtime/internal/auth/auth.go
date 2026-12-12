// Package auth verifies RS256 access tokens and consults the edge denylist.
//
// The realtime service never holds the signing key: it reads the public key
// the identity service publishes and verifies every token itself.
package auth

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"virtualcinema/realtime/internal/edge"
)

// Claims is the subset of the access token the realtime service relies on.
type Claims struct {
	Subject  string
	JTI      string
	Email    string
	Handle   string
	Name     string
	Role     string
	Verified bool
	Expires  time.Time
}

// Verifier checks signatures and revocation.
type Verifier struct {
	publicKey *rsa.PublicKey
	issuer    string
	audience  string
	edge      *edge.Client
	now       func() time.Time
}

// NewVerifier loads the public key and returns a verifier.
func NewVerifier(publicKeyPath, issuer, audience string, edgeClient *edge.Client) (*Verifier, error) {
	path := publicKeyPath
	if !strings.HasPrefix(path, "/") && !strings.Contains(path, ":") {
		// Relative paths are resolved against the repository root so the
		// service behaves the same from any working directory.
		path = resolvePath(path)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("auth: read public key %q: %w", path, err)
	}

	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, errors.New("auth: public key is not PEM encoded")
	}

	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("auth: parse public key: %w", err)
	}

	key, ok := parsed.(*rsa.PublicKey)
	if !ok {
		return nil, errors.New("auth: JWT signing key is not RSA")
	}

	return &Verifier{
		publicKey: key,
		issuer:    issuer,
		audience:  audience,
		edge:      edgeClient,
		now:       time.Now,
	}, nil
}

// ErrUnauthorized is returned for every rejected token.
var ErrUnauthorized = errors.New("auth: invalid token")

// Verify validates a compact JWT and returns its claims.
func (v *Verifier) Verify(ctx context.Context, token string) (*Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, ErrUnauthorized
	}

	headerJSON, err := base64URLDecode(parts[0])
	if err != nil {
		return nil, ErrUnauthorized
	}
	var header struct {
		Alg string `json:"alg"`
	}
	if err := json.Unmarshal(headerJSON, &header); err != nil {
		return nil, ErrUnauthorized
	}
	// Only RS256 is accepted. This is the algorithm-confusion guard.
	if header.Alg != "RS256" {
		return nil, ErrUnauthorized
	}

	signature, err := base64URLDecode(parts[2])
	if err != nil {
		return nil, ErrUnauthorized
	}

	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(v.publicKey, crypto.SHA256, digest[:], signature); err != nil {
		return nil, ErrUnauthorized
	}

	payloadJSON, err := base64URLDecode(parts[1])
	if err != nil {
		return nil, ErrUnauthorized
	}
	var payload struct {
		Issuer   string `json:"iss"`
		Audience any    `json:"aud"`
		Subject  string `json:"sub"`
		JTI      string `json:"jti"`
		Expires  int64  `json:"exp"`
		Email    string `json:"email"`
		Handle   string `json:"handle"`
		Name     string `json:"name"`
		Role     string `json:"role"`
		Verified bool   `json:"ver"`
	}
	if err := json.Unmarshal(payloadJSON, &payload); err != nil {
		return nil, ErrUnauthorized
	}

	if payload.Issuer != v.issuer {
		return nil, ErrUnauthorized
	}
	if !audienceMatches(payload.Audience, v.audience) {
		return nil, ErrUnauthorized
	}
	if payload.Subject == "" || payload.Expires == 0 {
		return nil, ErrUnauthorized
	}
	if !v.now().Before(time.Unix(payload.Expires, 0)) {
		return nil, ErrUnauthorized
	}
	if payload.JTI != "" && v.isDenied(ctx, payload.JTI) {
		return nil, ErrUnauthorized
	}

	return &Claims{
		Subject:  payload.Subject,
		JTI:      payload.JTI,
		Email:    payload.Email,
		Handle:   payload.Handle,
		Name:     payload.Name,
		Role:     payload.Role,
		Verified: payload.Verified,
		Expires:  time.Unix(payload.Expires, 0),
	}, nil
}

func (v *Verifier) isDenied(ctx context.Context, jti string) bool {
	if v.edge == nil {
		return false
	}
	rows, err := v.edge.Query(ctx,
		"SELECT 1 AS hit FROM session_denylist WHERE jti = ? AND expires_at > ? LIMIT 1",
		jti, time.Now().UnixMilli(),
	)
	if err != nil {
		// Fail open: the signature is the primary control and the denylist is
		// a revocation accelerator. A dead edge endpoint must not lock every
		// user out of a live party.
		return false
	}
	return len(rows) > 0
}

func audienceMatches(raw any, expected string) bool {
	switch typed := raw.(type) {
	case string:
		return typed == expected
	case []any:
		for _, item := range typed {
			if text, ok := item.(string); ok && text == expected {
				return true
			}
		}
	}
	return false
}

func base64URLDecode(value string) ([]byte, error) {
	if remainder := len(value) % 4; remainder != 0 {
		value += strings.Repeat("=", 4-remainder)
	}
	return base64.URLEncoding.DecodeString(value)
}

func resolvePath(relative string) string {
	dir, err := os.Getwd()
	if err != nil {
		return relative
	}
	for i := 0; i < 6; i++ {
		candidate := dir + string(os.PathSeparator) + relative
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
		parent := dir
		for j := len(dir) - 1; j >= 0; j-- {
			if dir[j] == os.PathSeparator {
				parent = dir[:j]
				break
			}
		}
		if parent == dir || parent == "" {
			break
		}
		dir = parent
	}
	return relative
}
