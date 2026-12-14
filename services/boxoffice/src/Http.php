<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

/** Immutable view of the incoming request. */
final class Request
{
    /** @var array<string, string> */
    private array $headers;

    /** @var array<string, mixed> */
    private array $body;

    /** @var array<string, string> */
    private array $query;

    private function __construct(
        public readonly string $method,
        public readonly string $path,
        array $headers,
        array $body,
        array $query,
        public readonly string $requestId
    ) {
        $this->headers = $headers;
        $this->body = $body;
        $this->query = $query;
    }

    public static function capture(): self
    {
        $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

        // Serverless mounts this app under a path prefix (e.g. /boxoffice-api).
        // Strip it so the router keeps seeing the same paths it sees locally.
        $prefix = rtrim(Config::get('BOXOFFICE_URL_PREFIX', ''), '/');
        if ($prefix !== '' && ($path === $prefix || str_starts_with($path, $prefix . '/'))) {
            $path = substr($path, strlen($prefix));
            if ($path === '') {
                $path = '/';
            }
        }

        $path = rtrim($path, '/');
        if ($path === '') {
            $path = '/';
        }

        $headers = [];
        foreach ($_SERVER as $key => $value) {
            if (str_starts_with($key, 'HTTP_')) {
                $name = strtolower(str_replace('_', '-', substr($key, 5)));
                $headers[$name] = (string) $value;
            }
        }
        if (isset($_SERVER['CONTENT_TYPE'])) {
            $headers['content-type'] = (string) $_SERVER['CONTENT_TYPE'];
        }

        $raw = file_get_contents('php://input') ?: '';
        $body = [];
        if ($raw !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) {
                $body = $decoded;
            } elseif (self::isJson($headers)) {
                throw new ValidationError('Request body is not valid JSON.');
            }
        }

        $query = [];
        foreach ($_GET as $key => $value) {
            if (is_string($value)) {
                $query[(string) $key] = $value;
            }
        }

        $requestId = $headers['x-request-id'] ?? bin2hex(random_bytes(8));

        return new self($method, $path, $headers, $body, $query, $requestId);
    }

    /** @param array<string, string> $headers */
    private static function isJson(array $headers): bool
    {
        return str_contains($headers['content-type'] ?? '', 'json');
    }

    public function header(string $name): ?string
    {
        return $this->headers[strtolower($name)] ?? null;
    }

    public function bearerToken(): ?string
    {
        $header = $this->header('authorization');
        if ($header === null) {
            return null;
        }
        if (preg_match('/^Bearer\s+(.+)$/i', $header, $matches) !== 1) {
            return null;
        }
        return trim($matches[1]);
    }

    public function idempotencyKey(): ?string
    {
        $key = $this->header('idempotency-key');
        if ($key === null || trim($key) === '') {
            return null;
        }
        return mb_substr(trim($key), 0, 120);
    }

    /** @return array<string, mixed> */
    public function all(): array
    {
        return $this->body;
    }

    public function input(string $key, mixed $default = null): mixed
    {
        return $this->body[$key] ?? $default;
    }

    public function requiredString(string $key, int $maxLength = 2000): string
    {
        $value = $this->body[$key] ?? null;
        if (!is_string($value) || trim($value) === '') {
            throw new ValidationError("{$key} is required.", ['field' => $key]);
        }
        return mb_substr(trim($value), 0, $maxLength);
    }

    public function queryString(string $key, ?string $default = null): ?string
    {
        $value = $this->query[$key] ?? null;
        return $value === null ? $default : $value;
    }

    public function queryInt(string $key, int $default, int $min = PHP_INT_MIN, int $max = PHP_INT_MAX): int
    {
        $raw = $this->query[$key] ?? null;
        if ($raw === null || !is_numeric($raw)) {
            return $default;
        }
        return max($min, min($max, (int) $raw));
    }

    public function intInput(string $key, int $min = 0, int $max = PHP_INT_MAX): int
    {
        $value = $this->body[$key] ?? null;
        if (!is_int($value) && !(is_string($value) && ctype_digit($value))) {
            throw new ValidationError("{$key} must be a whole number.", ['field' => $key]);
        }
        $int = (int) $value;
        if ($int < $min || $int > $max) {
            throw new ValidationError("{$key} is out of range.", ['field' => $key, 'min' => $min, 'max' => $max]);
        }
        return $int;
    }

    public function clientIp(): string
    {
        $forwarded = $this->header('x-forwarded-for');
        if ($forwarded !== null) {
            return trim(explode(',', $forwarded)[0]);
        }
        return (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    }
}

/** Small helper for writing responses. */
final class Response
{
    /** @param array<string, mixed> $body */
    public static function json(array $body, int $status = 200, array $headers = []): never
    {
        if (!headers_sent()) {
            http_response_code($status);
            header('Content-Type: application/json; charset=utf-8');
            header('X-Content-Type-Options: nosniff');
            header('Cache-Control: no-store');
            foreach ($headers as $name => $value) {
                header($name . ': ' . $value);
            }
        }
        echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    /** @param array<string, mixed> $body */
    public static function ok(array $body, array $headers = []): never
    {
        self::json($body, 200, $headers);
    }

    public static function created(array $body): never
    {
        self::json($body, 201);
    }

    public static function noContent(): never
    {
        http_response_code(204);
        exit;
    }
}
