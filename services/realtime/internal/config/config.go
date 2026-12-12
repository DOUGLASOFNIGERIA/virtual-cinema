// Package config loads settings from the environment, with a small .env loader
// so every service in the repository can be started the same way.
package config

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config is the resolved settings for the realtime service.
type Config struct {
	Port int

	DatabaseURL string
	MongoURL    string
	MongoDB     string

	EdgeURL   string
	EdgeToken string

	JWTPublicKeyPath string
	JWTIssuer        string
	JWTAudience      string

	AllowedOrigins []string
	Env            string

	PresenceTTL   time.Duration
	MessageLimit  int
	MaxMessageLen int
}

// Load reads the environment, filling in defaults and loading a .env file from
// the nearest parent directory if one exists.
func Load() (*Config, error) {
	loadDotEnv()

	cfg := &Config{
		Port:             envInt("REALTIME_PORT", 8080),
		DatabaseURL:      env("DATABASE_URL", "postgresql://vc_app:vc_app@127.0.0.1:55432/virtualcinema"),
		MongoURL:         env("MONGO_URL", "mongodb://127.0.0.1:27017"),
		MongoDB:          env("MONGO_DB", "virtualcinema"),
		EdgeURL:          strings.TrimRight(env("TURSO_URL", "http://127.0.0.1:8088"), "/"),
		EdgeToken:        env("TURSO_AUTH_TOKEN", ""),
		JWTPublicKeyPath: env("JWT_PUBLIC_KEY_PATH", ".data/keys/jwt_public.pem"),
		JWTIssuer:        env("JWT_ISSUER", "virtualcinema.identity"),
		JWTAudience:      env("JWT_AUDIENCE", "virtualcinema"),
		AllowedOrigins:   splitList(env("REALTIME_ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:5174")),
		Env:              env("APP_ENV", "development"),
		PresenceTTL:      time.Duration(envInt("REALTIME_PRESENCE_TTL_SECONDS", 90)) * time.Second,
		MessageLimit:     envInt("REALTIME_MESSAGE_PAGE_SIZE", 50),
		MaxMessageLen:    envInt("REALTIME_MAX_MESSAGE_LENGTH", 2000),
	}

	if cfg.Port < 1 || cfg.Port > 65535 {
		return nil, fmt.Errorf("REALTIME_PORT %d is not a valid port", cfg.Port)
	}
	if cfg.DatabaseURL == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}
	if len(cfg.AllowedOrigins) == 0 {
		cfg.AllowedOrigins = []string{"http://localhost:5173"}
	}

	return cfg, nil
}

// RepoRoot walks up from the working directory looking for the directory that
// holds .env.example, which is the repository root by definition.
func RepoRoot() string {
	dir, err := os.Getwd()
	if err != nil {
		return "."
	}
	for i := 0; i < 6; i++ {
		if _, err := os.Stat(filepath.Join(dir, ".env.example")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return "."
}

func loadDotEnv() {
	path := filepath.Join(RepoRoot(), ".env")
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, found := strings.Cut(line, "=")
		if !found {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		value = strings.Trim(value, `"'`)
		// Real environment variables win over the file, which is what every
		// deployment platform expects.
		if _, exists := os.LookupEnv(key); !exists {
			_ = os.Setenv(key, value)
		}
	}
}

func env(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok && value != "" {
		return value
	}
	return fallback
}

func envInt(key string, fallback int) int {
	value, ok := os.LookupEnv(key)
	if !ok || value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil {
		return fallback
	}
	return parsed
}

func splitList(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
