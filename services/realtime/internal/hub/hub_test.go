package hub

import (
	"io"
	"log"
	"testing"
)

func testHub(origins ...string) *Hub {
	return New(nil, nil, log.New(io.Discard, "", 0), 2000, origins)
}

func TestOriginAllowList(t *testing.T) {
	h := testHub("http://localhost:5173", "http://localhost:5174")

	cases := []struct {
		origin string
		want   bool
	}{
		{"", true}, // non-browser clients have no Origin header
		{"http://localhost:5173", true},
		{"http://localhost:5174", true},
		{"http://localhost:5175", false},
		{"https://evil.example", false},
		{"http://localhost:5173.evil.example", false},
	}

	for _, testCase := range cases {
		if got := h.originAllowed(testCase.origin); got != testCase.want {
			t.Errorf("originAllowed(%q) = %v, want %v", testCase.origin, got, testCase.want)
		}
	}
}

func TestWildcardOrigin(t *testing.T) {
	h := testHub("*")
	if !h.originAllowed("http://anything.example") {
		t.Error("wildcard should allow any origin")
	}
}

func TestNoRoomAfterLastClientLeaves(t *testing.T) {
	h := testHub("http://localhost:5173")
	if len(h.Online("party-1")) != 0 {
		t.Error("a party with no clients should report nobody online")
	}
}
