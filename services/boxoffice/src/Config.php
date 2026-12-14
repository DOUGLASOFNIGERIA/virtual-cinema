<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

/**
 * Configuration resolved once from the repository .env file and the process
 * environment. Environment variables win, so deployment never needs a file.
 */
final class Config
{
    /** @var array<string, string> */
    private static array $values = [];

    private static string $root = '';

    public static function boot(string $root): void
    {
        self::$root = $root;
        self::$values = self::parseEnvFile($root . DIRECTORY_SEPARATOR . '.env');

        foreach ($_SERVER as $key => $value) {
            if (!is_string($value)) {
                continue;
            }
            if (self::isKnown($key)) {
                self::$values[$key] = $value;
            }
        }
        foreach (getenv() as $key => $value) {
            if (is_string($value) && self::isKnown($key)) {
                self::$values[$key] = $value;
            }
        }
    }

    private static function isKnown(string $key): bool
    {
        return (bool) preg_match('/^[A-Z][A-Z0-9_]{2,}$/', $key);
    }

    /** @return array<string, string> */
    private static function parseEnvFile(string $path): array
    {
        if (!is_file($path)) {
            return [];
        }
        $values = [];
        foreach (file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#')) {
                continue;
            }
            if (!str_contains($line, '=')) {
                continue;
            }
            [$key, $value] = explode('=', $line, 2);
            $key = trim($key);
            $value = trim($value);
            if (strlen($value) >= 2 && (
                ($value[0] === '"' && str_ends_with($value, '"')) ||
                ($value[0] === "'" && str_ends_with($value, "'"))
            )) {
                $value = substr($value, 1, -1);
            }
            $values[$key] = $value;
        }
        return $values;
    }

    public static function root(): string
    {
        return self::$root;
    }

    public static function get(string $key, string $default = ''): string
    {
        return self::$values[$key] ?? $default;
    }

    public static function int(string $key, int $default): int
    {
        $raw = self::get($key, '');
        return is_numeric($raw) ? (int) $raw : $default;
    }

    public static function bool(string $key, bool $default = false): bool
    {
        $raw = strtolower(self::get($key, ''));
        if ($raw === '') {
            return $default;
        }
        return in_array($raw, ['1', 'true', 'yes', 'on'], true);
    }

    /** @return list<string> */
    public static function list(string $key, string $default = ''): array
    {
        $raw = self::get($key, $default);
        if (trim($raw) === '') {
            return [];
        }
        return array_values(array_filter(array_map('trim', explode(',', $raw)), static fn ($v) => $v !== ''));
    }

    public static function isProduction(): bool
    {
        return self::get('APP_ENV', 'development') === 'production';
    }

    public static function databaseDsn(): string
    {
        $url = self::get('DATABASE_URL', 'postgresql://vc_app:vc_app@127.0.0.1:55432/virtualcinema');
        $parts = parse_url($url);
        if ($parts === false || !isset($parts['host'])) {
            throw new \RuntimeException('DATABASE_URL could not be parsed');
        }
        $database = ltrim($parts['path'] ?? '/virtualcinema', '/');
        $port = $parts['port'] ?? 5432;
        $user = $parts['user'] ?? 'vc_app';
        $password = isset($parts['pass']) ? urldecode($parts['pass']) : '';

        $dsn = sprintf(
            'pgsql:host=%s;port=%d;dbname=%s;user=%s;password=%s;connect_timeout=5',
            $parts['host'],
            $port,
            $database,
            $user,
            $password
        );

        // Neon's proxy needs the endpoint id when the client libpq lacks SNI
        // support (common with bundled PHP builds). Harmless for other hosts.
        $query = [];
        parse_str($parts['query'] ?? '', $query);
        if (isset($query['sslmode'])) {
            $dsn .= ';sslmode=' . $query['sslmode'];
        }
        if (preg_match('/^(ep-[a-z0-9-]+?)(?:-pooler)?\./', (string) $parts['host'], $matches)) {
            $dsn .= ';options=endpoint=' . $matches[1];
        }

        return $dsn;
    }
}
