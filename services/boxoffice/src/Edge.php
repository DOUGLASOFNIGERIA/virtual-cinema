<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

/**
 * Turso (libSQL) client over the Hrana v2 HTTP pipeline protocol.
 *
 * Uses stream contexts rather than the curl extension so the service runs on a
 * stock PHP build. Same wire format as Turso Cloud and services/edge-sim.
 */
final class Edge
{
    /**
     * @param list<mixed> $args
     * @return list<array<string, mixed>>
     */
    public static function query(string $sql, array $args = []): array
    {
        $response = self::pipeline([
            [
                'type' => 'execute',
                'stmt' => [
                    'sql' => $sql,
                    'args' => array_map([self::class, 'encode'], $args),
                    'want_rows' => true,
                ],
            ],
        ]);

        $result = $response[0] ?? [];
        $columns = [];
        foreach ($result['cols'] ?? [] as $index => $col) {
            $columns[$index] = (string) ($col['name'] ?? ('col' . $index));
        }

        $rows = [];
        foreach ($result['rows'] ?? [] as $row) {
            $mapped = [];
            foreach ($row as $index => $cell) {
                $mapped[$columns[$index]] = self::decode($cell);
            }
            $rows[] = $mapped;
        }
        return $rows;
    }

    /** Execute without reading rows (writes, denylist inserts, cache fills). */
    public static function exec(string $sql, array $args = []): void
    {
        self::pipeline([
            [
                'type' => 'execute',
                'stmt' => [
                    'sql' => $sql,
                    'args' => array_map([self::class, 'encode'], $args),
                    'want_rows' => false,
                ],
            ],
        ]);
    }

    public static function putCache(string $key, string $json, int $ttlSeconds): void
    {
        $now = (int) (microtime(true) * 1000);
        self::exec(
            'INSERT INTO search_cache (cache_key, payload, hits, expires_at, created_at)
             VALUES (?, ?, 0, ?, ?)
             ON CONFLICT (cache_key) DO UPDATE SET
                payload = excluded.payload,
                expires_at = excluded.expires_at,
                created_at = excluded.created_at',
            [$key, $json, $now + $ttlSeconds * 1000, $now]
        );
    }

    public static function getCache(string $key): ?string
    {
        $rows = self::query(
            'SELECT payload FROM search_cache WHERE cache_key = ? AND expires_at > ? LIMIT 1',
            [$key, (int) (microtime(true) * 1000)]
        );
        return isset($rows[0]['payload']) ? (string) $rows[0]['payload'] : null;
    }

    /**
     * @param list<array<string, mixed>> $requests
     * @return list<array<string, mixed>>
     */
    private static function pipeline(array $requests): array
    {
        $url = rtrim(Config::get('TURSO_URL', 'http://127.0.0.1:8088'), '/') . '/v2/pipeline';
        $payload = json_encode(['requests' => $requests], JSON_UNESCAPED_SLASHES);

        $context = stream_context_create([
            'http' => [
                'method' => 'POST',
                'header' => implode("\r\n", array_filter([
                    'Content-Type: application/json',
                    'Accept: application/json',
                    Config::get('TURSO_AUTH_TOKEN') !== ''
                        ? 'Authorization: Bearer ' . Config::get('TURSO_AUTH_TOKEN')
                        : null,
                ])),
                'content' => $payload,
                'timeout' => 5.0,
                'ignore_errors' => true,
            ],
        ]);

        $raw = @file_get_contents($url, false, $context);
        if ($raw === false) {
            throw new ServiceUnavailable('Edge layer is unreachable.');
        }

        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            throw new ServiceUnavailable('Edge layer returned a malformed response.');
        }
        if (isset($decoded['error'])) {
            throw new ServiceUnavailable('Edge layer rejected the request.', [
                'detail' => $decoded['error']['message'] ?? null,
            ]);
        }

        $results = [];
        foreach ($decoded['results'] ?? [] as $entry) {
            if (($entry['type'] ?? '') !== 'ok') {
                $error = $entry['error'] ?? [];
                throw new ServiceUnavailable('Edge statement failed.', [
                    'detail' => ($error['code'] ?? 'EDGE') . ': ' . ($error['message'] ?? ''),
                ]);
            }
            $results[] = $entry['response']['result'] ?? [];
        }
        return $results;
    }

    /** @return array<string, mixed> */
    private static function encode(mixed $value): array
    {
        if ($value === null) {
            return ['type' => 'null'];
        }
        if (is_bool($value)) {
            return ['type' => 'integer', 'value' => $value ? '1' : '0'];
        }
        if (is_int($value)) {
            return ['type' => 'integer', 'value' => (string) $value];
        }
        if (is_float($value)) {
            return ['type' => 'real', 'value' => $value];
        }
        return ['type' => 'text', 'value' => (string) $value];
    }

    private static function decode(mixed $cell): mixed
    {
        if (!is_array($cell)) {
            return null;
        }
        $type = $cell['type'] ?? 'null';
        $value = $cell['value'] ?? null;
        return match ($type) {
            'null' => null,
            'integer' => (int) $value,
            'real' => (float) $value,
            default => $value,
        };
    }
}
