<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

use Throwable;

/** Base class for errors that map cleanly onto an HTTP status. */
abstract class HttpException extends \RuntimeException
{
    /** @param array<string, mixed> $details */
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly int $status,
        public readonly array $details = []
    ) {
        parent::__construct($message);
    }
}

final class ValidationError extends HttpException
{
    /** @param array<string, mixed> $details */
    public function __construct(string $message = 'Some fields need attention.', array $details = [])
    {
        parent::__construct('VALIDATION_ERROR', $message, 422, $details);
    }
}

final class Unauthorized extends HttpException
{
    public function __construct(string $message = 'Please sign in to continue.')
    {
        parent::__construct('UNAUTHENTICATED', $message, 401);
    }
}

final class Forbidden extends HttpException
{
    public function __construct(string $message = 'You do not have access to that.')
    {
        parent::__construct('FORBIDDEN', $message, 403);
    }
}

final class NotFound extends HttpException
{
    public function __construct(string $message = 'Not found.')
    {
        parent::__construct('NOT_FOUND', $message, 404);
    }
}

final class Conflict extends HttpException
{
    /** @param array<string, mixed> $details */
    public function __construct(string $message, string $code = 'CONFLICT', array $details = [])
    {
        parent::__construct($code, $message, 409, $details);
    }
}

final class RateLimited extends HttpException
{
    public function __construct(string $message = 'Too many requests. Try again shortly.')
    {
        parent::__construct('RATE_LIMITED', $message, 429);
    }
}

final class ServiceUnavailable extends HttpException
{
    /** @param array<string, mixed> $details */
    public function __construct(string $message = 'Service temporarily unavailable.', array $details = [])
    {
        parent::__construct('SERVICE_UNAVAILABLE', $message, 503, $details);
    }
}

/** Insufficient funds, sold-out seats, login required to buy — payment-shaped. */
final class PaymentRequired extends HttpException
{
    /** @param array<string, mixed> $details */
    public function __construct(string $message, string $code = 'PAYMENT_REQUIRED', array $details = [])
    {
        parent::__construct($code, $message, 402, $details);
    }
}

final class Errors
{
    /** @param array<string, mixed> $payload */
    public static function send(int $status, array $payload): void
    {
        if (!headers_sent()) {
            http_response_code($status);
            header('Content-Type: application/json; charset=utf-8');
            header('X-Content-Type-Options: nosniff');
        }
        echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    public static function renderHttp(HttpException $exception): void
    {
        $body = [
            'error' => [
                'code' => $exception->errorCode,
                'message' => $exception->getMessage(),
            ],
        ];
        if ($exception->details !== []) {
            $body['error']['details'] = array_filter(
                $exception->details,
                static fn ($value) => $value !== null
            );
        }
        self::send($exception->status, $body);
    }

    public static function renderUncaught(Throwable $throwable): void
    {
        if ($throwable instanceof HttpException) {
            self::renderHttp($throwable);
            return;
        }

        error_log(sprintf(
            '[boxoffice] unhandled %s: %s in %s:%d',
            $throwable::class,
            $throwable->getMessage(),
            $throwable->getFile(),
            $throwable->getLine()
        ));

        self::send(500, [
            'error' => [
                'code' => 'INTERNAL_ERROR',
                'message' => 'Something went wrong on our side. The incident has been logged.',
                'details' => Config::isProduction() ? [] : ['detail' => $throwable->getMessage()],
            ],
        ]);
    }
}
