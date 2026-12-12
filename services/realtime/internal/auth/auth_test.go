package auth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type tokenFixture struct {
	verifier *Verifier
	key      *rsa.PrivateKey
}

func newFixture(t *testing.T) *tokenFixture {
	t.Helper()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}

	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatalf("marshal public key: %v", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})

	path := filepath.Join(t.TempDir(), "jwt_public.pem")
	if err := os.WriteFile(path, pemBytes, 0o600); err != nil {
		t.Fatalf("write public key: %v", err)
	}

	verifier, err := NewVerifier(path, "virtualcinema.identity", "virtualcinema", nil)
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	return &tokenFixture{verifier: verifier, key: key}
}

func (f *tokenFixture) sign(t *testing.T, header map[string]any, claims map[string]any) string {
	t.Helper()

	headerJSON, _ := json.Marshal(header)
	claimsJSON, _ := json.Marshal(claims)
	unsigned := base64.RawURLEncoding.EncodeToString(headerJSON) + "." +
		base64.RawURLEncoding.EncodeToString(claimsJSON)

	digest := sha256.Sum256([]byte(unsigned))
	signature, err := rsa.SignPKCS1v15(rand.Reader, f.key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func validClaims(expires int64) map[string]any {
	return map[string]any{
		"iss":    "virtualcinema.identity",
		"aud":    "virtualcinema",
		"sub":    "11111111-1111-4111-8111-111111111111",
		"jti":    "22222222-2222-4222-8222-222222222222",
		"exp":    expires,
		"email":  "ada@virtualcinema.example",
		"handle": "ada",
		"name":   "Ada Lovelace",
		"role":   "member",
		"ver":    true,
	}
}

func TestVerifyAcceptsAValidToken(t *testing.T) {
	fixture := newFixture(t)
	token := fixture.sign(t,
		map[string]any{"alg": "RS256", "typ": "JWT"},
		validClaims(time.Now().Add(5*time.Minute).Unix()),
	)

	claims, err := fixture.verifier.Verify(context.Background(), token)
	if err != nil {
		t.Fatalf("expected success, got %v", err)
	}
	if claims.Subject != "11111111-1111-4111-8111-111111111111" {
		t.Errorf("subject = %q", claims.Subject)
	}
	if claims.Handle != "ada" {
		t.Errorf("handle = %q", claims.Handle)
	}
	if !claims.Verified {
		t.Error("verified flag was lost")
	}
}

func TestVerifyRejectsAlgorithmSubstitution(t *testing.T) {
	fixture := newFixture(t)
	claims := validClaims(time.Now().Add(5 * time.Minute).Unix())

	headerJSON, _ := json.Marshal(map[string]any{"alg": "none", "typ": "JWT"})
	claimsJSON, _ := json.Marshal(claims)
	token := base64.RawURLEncoding.EncodeToString(headerJSON) + "." +
		base64.RawURLEncoding.EncodeToString(claimsJSON) + "."

	if _, err := fixture.verifier.Verify(context.Background(), token); err == nil {
		t.Fatal("alg=none was accepted")
	}
}

func TestVerifyRejectsExpiredToken(t *testing.T) {
	fixture := newFixture(t)
	token := fixture.sign(t,
		map[string]any{"alg": "RS256"},
		validClaims(time.Now().Add(-time.Minute).Unix()),
	)
	if _, err := fixture.verifier.Verify(context.Background(), token); err == nil {
		t.Fatal("an expired token was accepted")
	}
}

func TestVerifyRejectsWrongAudience(t *testing.T) {
	fixture := newFixture(t)
	claims := validClaims(time.Now().Add(5 * time.Minute).Unix())
	claims["aud"] = "some-other-service"
	token := fixture.sign(t, map[string]any{"alg": "RS256"}, claims)

	if _, err := fixture.verifier.Verify(context.Background(), token); err == nil {
		t.Fatal("a token for another audience was accepted")
	}
}

func TestVerifyRejectsWrongIssuer(t *testing.T) {
	fixture := newFixture(t)
	claims := validClaims(time.Now().Add(5 * time.Minute).Unix())
	claims["iss"] = "evil.example"
	token := fixture.sign(t, map[string]any{"alg": "RS256"}, claims)

	if _, err := fixture.verifier.Verify(context.Background(), token); err == nil {
		t.Fatal("a token from another issuer was accepted")
	}
}

func TestVerifyRejectsTamperedSignature(t *testing.T) {
	fixture := newFixture(t)
	token := fixture.sign(t, map[string]any{"alg": "RS256"},
		validClaims(time.Now().Add(5*time.Minute).Unix()))

	// Change the payload without re-signing. The header and signature stay
	// intact, so only signature verification can catch this.
	raw := []byte(token)
	for i := 0; i < len(raw); i++ {
		if raw[i] == 'a' {
			raw[i] = 'b'
			break
		}
	}

	if _, err := fixture.verifier.Verify(context.Background(), string(raw)); err == nil {
		t.Fatal("a tampered token was accepted")
	}
}

func TestVerifyRejectsGarbage(t *testing.T) {
	fixture := newFixture(t)
	for _, token := range []string{"", "a", "a.b", "a.b.c", "....", "not a jwt"} {
		if _, err := fixture.verifier.Verify(context.Background(), token); err == nil {
			t.Errorf("garbage token %q was accepted", token)
		}
	}
}
