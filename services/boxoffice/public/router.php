<?php

declare(strict_types=1);

/**
 * Router for the PHP built-in server.
 *
 * Static files are served as-is; everything else goes to the front controller.
 */

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$file = __DIR__ . $path;

if ($path !== '/' && is_file($file)) {
    return false;
}

require __DIR__ . '/index.php';
