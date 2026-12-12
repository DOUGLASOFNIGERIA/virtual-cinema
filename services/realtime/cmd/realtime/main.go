// Command realtime runs the watch-party service: REST for room setup and a
// WebSocket for chat, presence and shared playback.
package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"virtualcinema/realtime/internal/auth"
	"virtualcinema/realtime/internal/config"
	"virtualcinema/realtime/internal/edge"
	"virtualcinema/realtime/internal/httpapi"
	"virtualcinema/realtime/internal/hub"
	"virtualcinema/realtime/internal/store"
)

func main() {
	logger := log.New(os.Stdout, "", log.LstdFlags|log.Lmicroseconds)

	cfg, err := config.Load()
	if err != nil {
		logger.Fatalf("[realtime] configuration: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pg, err := store.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		logger.Fatalf("[realtime] %v", err)
	}
	defer pg.Close()

	mongo, err := store.OpenMongo(ctx, cfg.MongoURL, cfg.MongoDB)
	if err != nil {
		logger.Fatalf("[realtime] %v", err)
	}
	defer mongo.Close(context.Background())

	edgeClient := edge.New(cfg.EdgeURL, cfg.EdgeToken)
	if edgeClient.Ping(ctx) {
		logger.Printf("[realtime] edge reachable at %s", cfg.EdgeURL)
	} else {
		logger.Printf("[realtime] WARNING edge unreachable at %s; revocation and invites will fail open", cfg.EdgeURL)
	}

	verifier, err := auth.NewVerifier(cfg.JWTPublicKeyPath, cfg.JWTIssuer, cfg.JWTAudience, edgeClient)
	if err != nil {
		logger.Fatalf("[realtime] %v", err)
	}

	partyHub := hub.New(pg, mongo, logger, cfg.MaxMessageLen, cfg.AllowedOrigins)
	server := httpapi.New(cfg, pg, mongo, edgeClient, verifier, partyHub, logger)

	httpServer := &http.Server{
		Addr:              listenAddr(cfg.Port),
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No WriteTimeout: a WebSocket connection is long-lived and must not be
		// cut off by the HTTP server's write deadline.
	}

	shutdown := make(chan os.Signal, 1)
	signal.Notify(shutdown, os.Interrupt, syscall.SIGTERM)

	go func() {
		logger.Printf("[realtime] listening on http://%s (env=%s)", httpServer.Addr, cfg.Env)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Fatalf("[realtime] serve: %v", err)
		}
	}()

	<-shutdown
	logger.Printf("[realtime] shutting down")

	shutdownCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		logger.Printf("[realtime] shutdown: %v", err)
	}
}

// listenAddr binds to loopback in development and to every interface when the
// deployment platform expects a routable port.
func listenAddr(port int) string {
	host := os.Getenv("REALTIME_HOST")
	if host == "" {
		if os.Getenv("APP_ENV") == "production" {
			host = "0.0.0.0"
		} else {
			host = "127.0.0.1"
		}
	}
	return net.JoinHostPort(host, strconv.Itoa(port))
}
