<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

/**
 * RS256 access-token verification.
 *
 * The box office never holds the signing key. It verifies with the public key,
 * checks the claim set, and consults the edge denylist so a logout takes
 * effect on this service too.
 */
final class Auth
{
    /** @var array<string, mixed>|null */
    private static ?array $claims = null;

    private static bool $resolved = false;

    private static ?string $publicKey = null;

    /** @return array<string, mixed>|null */
    public static function claims(Request $request): ?array
    {
        if (self::$resolved) {
            return self::$claims;
        }
        self::$resolved = true;

        $token = $request->bearerToken();
        if ($token === null) {
            self::$claims = null;
            return null;
        }

        self::$claims = self::verify($token);
        return self::$claims;
    }

    /** @return array<string, mixed> */
    public static function require(Request $request): array
    {
        $claims = self::claims($request);
        if ($claims === null) {
            throw new Unauthorized();
        }
        return $claims;
    }

    public static function userId(Request $request): string
    {
        return (string) self::require($request)['sub'];
    }

    public static function isStaff(Request $request): bool
    {
        $claims = self::claims($request);
        return $claims !== null && in_array($claims['role'] ?? 'member', ['boxoffice', 'admin'], true);
    }

    public static function reset(): void
    {
        self::$claims = null;
        self::$resolved = false;
    }

    /** @return array<string, mixed>|null */
    private static function verify(string $token): ?array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 3) {
            return null;
        }
        [$encodedHeader, $encodedPayload, $encodedSignature] = $parts;

        $header = json_decode(self::base64UrlDecode($encodedHeader), true);
        $payload = json_decode(self::base64UrlDecode($encodedPayload), true);
        if (!is_array($header) || !is_array($payload)) {
            return null;
        }

        // Reject anything that is not RS256. This is the alg-confusion guard.
        if (($header['alg'] ?? '') !== 'RS256') {
            return null;
        }

        $signature = self::base64UrlDecode($encodedSignature);
        $verified = openssl_verify(
            $encodedHeader . '.' . $encodedPayload,
            $signature,
            self::publicKey(),
            OPENSSL_ALGO_SHA256
        );
        if ($verified !== 1) {
            return null;
        }

        $now = time();
        $issuer = Config::get('JWT_ISSUER', 'virtualcinema.identity');
        $audience = Config::get('JWT_AUDIENCE', 'virtualcinema');

        if (($payload['iss'] ?? '') !== $issuer) {
            return null;
        }
        if (($payload['aud'] ?? '') !== $audience) {
            return null;
        }
        if (!is_numeric($payload['exp'] ?? null) || (int) $payload['exp'] <= $now) {
            return null;
        }
        if (!is_string($payload['sub'] ?? null) || $payload['sub'] === '') {
            return null;
        }

        $jti = $payload['jti'] ?? null;
        if (is_string($jti) && $jti !== '' && self::isDenied($jti)) {
            return null;
        }

        return $payload;
    }

    private static function isDenied(string $jti): bool
    {
        try {
            $rows = Edge::query(
                'SELECT 1 AS hit FROM session_denylist WHERE jti = ? AND expires_at > ? LIMIT 1',
                [$jti, (int) (microtime(true) * 1000)]
            );
            return $rows !== [];
        } catch (\Throwable $throwable) {
            // Fail open: the signature is the primary control and the denylist
            // is a revocation accelerator. Log loudly so this is visible.
            error_log('[boxoffice] edge denylist unreachable: ' . $throwable->getMessage());
            return false;
        }
    }

    private static function publicKey(): string
    {
        if (self::$publicKey !== null) {
            return self::$publicKey;
        }

        $inline = Config::get('JWT_PUBLIC_KEY_PEM', '');
        if ($inline !== '') {
            self::$publicKey = str_replace('\\n', "\n", $inline);
            return self::$publicKey;
        }

        $path = Config::root() . DIRECTORY_SEPARATOR
            . str_replace('/', DIRECTORY_SEPARATOR, Config::get('JWT_PUBLIC_KEY_PATH', '.data/keys/jwt_public.pem'));

        if (!is_file($path)) {
            throw new ServiceUnavailable('JWT public key is not available to the box office.');
        }

        self::$publicKey = (string) file_get_contents($path);
        return self::$publicKey;
    }

    private static function base64UrlDecode(string $value): string
    {
        $remainder = strlen($value) % 4;
        if ($remainder !== 0) {
            $value .= str_repeat('=', 4 - $remainder);
        }
        $decoded = base64_decode(strtr($value, '-_', '+/'), true);
        return $decoded === false ? '' : $decoded;
    }
}
