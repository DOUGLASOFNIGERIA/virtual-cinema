// Package main implements a local stand-in for Turso (libSQL).
//
// It serves the real Hrana v2 HTTP pipeline protocol that Turso Cloud speaks
// (POST /v2/pipeline), backed by SQLite. That means the Django, PHP and Go
// clients exercise the same code path and the same wire format in development
// as they do in production; only the engine underneath differs. Pointing
// TURSO_URL at a cloud database requires no client change.
//
// This is a development utility. It is not hardened for public exposure.
package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8088", "listen address")
	dbPath := flag.String("db", "../../.data/edge.db", "sqlite database file")
	schema := flag.String("schema", "../../db/turso/schema.sql", "edge schema to apply on boot")
	flag.Parse()

	store, err := OpenStore(*dbPath)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}
	defer store.Close()

	if *schema != "" {
		if _, statErr := os.Stat(*schema); statErr == nil {
			if err := store.ApplySchemaFile(*schema); err != nil {
				log.Fatalf("apply schema %s: %v", *schema, err)
			}
			log.Printf("schema applied from %s", *schema)
		} else {
			log.Printf("schema %s not found, skipping", *schema)
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/v2/pipeline", store.handlePipeline)
	mux.HandleFunc("/v2/execute", store.handleSingleExecute)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":     true,
			"engine": "sqlite (hrana-compatible)",
			"time":   time.Now().UTC().Format(time.RFC3339),
		})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{
			"service":  "virtualcinema-edge-sim",
			"protocol": "hrana-v2",
			"endpoint": "/v2/pipeline",
		})
	})

	srv := &http.Server{
		Addr:              *addr,
		Handler:           withLogging(mux),
		ReadHeaderTimeout: 10 * time.Second,
	}

	log.Printf("edge-sim listening on http://%s (hrana v2 -> sqlite %s)", *addr, *dbPath)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("serve: %v", err)
	}
}

func withLogging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: 200}
		next.ServeHTTP(rec, r)
		if r.URL.Path != "/healthz" {
			log.Printf("%s %s %d %s", r.Method, r.URL.Path, rec.status, time.Since(start).Round(time.Millisecond))
		}
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(body)
}

// writeError emits a Hrana-shaped error body so real Turso error handling is
// exercised locally.
func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}

func trimSQL(sql string) string {
	return strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(sql), ";"))
}
