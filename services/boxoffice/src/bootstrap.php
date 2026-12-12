<?php

declare(strict_types=1);

/**
 * Bootstrap for the Virtual Cinema box office service.
 *
 * No Composer, no framework. The commerce surface is plain PDO and explicit
 * SQL so every ledger movement is visible in the code that causes it.
 */

use VirtualCinema\BoxOffice\Config;
use VirtualCinema\BoxOffice\Errors;

// Most classes live in a file named after them. These do not: they are small
// value types and error types grouped by concern, so the map keeps the
// autoloader one-lookup instead of guessing at file names.
const BOXOFFICE_GROUPED = [
    'Request' => 'Http.php',
    'Response' => 'Http.php',
    'Errors' => 'Errors.php',
    'HttpException' => 'Errors.php',
    'ValidationError' => 'Errors.php',
    'Unauthorized' => 'Errors.php',
    'Forbidden' => 'Errors.php',
    'NotFound' => 'Errors.php',
    'Conflict' => 'Errors.php',
    'RateLimited' => 'Errors.php',
    'ServiceUnavailable' => 'Errors.php',
    'PaymentRequired' => 'Errors.php',
];

spl_autoload_register(static function (string $class): void {
    $prefix = 'VirtualCinema\\BoxOffice\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $relative = substr($class, strlen($prefix));

    if (!str_contains($relative, '\\') && isset(BOXOFFICE_GROUPED[$relative])) {
        $path = __DIR__ . '/' . BOXOFFICE_GROUPED[$relative];
        if (is_file($path)) {
            require_once $path;
        }
        return;
    }

    $path = __DIR__ . '/' . str_replace('\\', '/', $relative) . '.php';
    if (is_file($path)) {
        require_once $path;
    }
});

// services/boxoffice/src/bootstrap.php -> repository root
Config::boot(dirname(__DIR__, 3));

set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

// Any uncaught throwable becomes a JSON error, never an HTML traceback.
set_exception_handler(static function (Throwable $throwable): void {
    Errors::renderUncaught($throwable);
});
