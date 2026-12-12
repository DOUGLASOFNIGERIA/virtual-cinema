package store

import (
	"regexp"
	"testing"
)

var inviteCodePattern = regexp.MustCompile(`^[A-HJ-NP-Z2-9]{8}$`)

func TestNewInviteCodeIsUnambiguous(t *testing.T) {
	for i := 0; i < 200; i++ {
		code, err := newInviteCode()
		if err != nil {
			t.Fatalf("generate: %v", err)
		}
		if !inviteCodePattern.MatchString(code) {
			t.Fatalf("code %q does not match the database constraint", code)
		}
	}
}

func TestNewInviteCodeIsRandom(t *testing.T) {
	seen := make(map[string]struct{}, 500)
	for i := 0; i < 500; i++ {
		code, err := newInviteCode()
		if err != nil {
			t.Fatalf("generate: %v", err)
		}
		if _, duplicate := seen[code]; duplicate {
			t.Fatalf("duplicate code %q after %d draws", code, i)
		}
		seen[code] = struct{}{}
	}
}

func TestNewTokenIsURLSafe(t *testing.T) {
	pattern := regexp.MustCompile(`^[A-Za-z0-9_-]{24}$`)
	for i := 0; i < 50; i++ {
		token, err := NewToken()
		if err != nil {
			t.Fatalf("token: %v", err)
		}
		if !pattern.MatchString(token) {
			t.Fatalf("token %q is not URL safe", token)
		}
	}
}
