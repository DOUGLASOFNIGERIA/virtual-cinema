<?php

declare(strict_types=1);

/**
 * Box office front controller.
 *
 * The whole commerce surface is routed here. Run it with the PHP built-in
 * server during development:
 *
 *   tools/php/php.exe -S 127.0.0.1:8081 -t services/boxoffice/public \
 *       services/boxoffice/public/router.php
 */

use VirtualCinema\BoxOffice\Config;
use VirtualCinema\BoxOffice\Errors;
use VirtualCinema\BoxOffice\Request;
use VirtualCinema\BoxOffice\Response;
use VirtualCinema\BoxOffice\Router;
use VirtualCinema\BoxOffice\Controllers\GiftsController;
use VirtualCinema\BoxOffice\Controllers\MarketController;
use VirtualCinema\BoxOffice\Controllers\MoviesController;
use VirtualCinema\BoxOffice\Controllers\OrdersController;
use VirtualCinema\BoxOffice\Controllers\ShopController;
use VirtualCinema\BoxOffice\Controllers\ShowtimesController;
use VirtualCinema\BoxOffice\Controllers\WalletController;

require dirname(__DIR__) . '/src/bootstrap.php';

// --- CORS -------------------------------------------------------------------

$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$allowed = Config::list('CORS_ALLOWED_ORIGINS', 'http://localhost:5173,http://localhost:5174,http://localhost:5175');

if ($origin !== '' && in_array($origin, $allowed, true)) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS');
    header('Access-Control-Allow-Headers: authorization,content-type,idempotency-key,x-request-id,x-client');
    header('Access-Control-Max-Age: 600');
    header('Access-Control-Expose-Headers: X-Request-Id, X-Response-Time');
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$startedAt = microtime(true);
$request = Request::capture();
header('X-Request-Id: ' . $request->requestId);

// --- routes -----------------------------------------------------------------

$router = new Router();

$router->get('/healthz', static function (Request $request): never {
    $databaseOk = true;
    try {
        \VirtualCinema\BoxOffice\Db::connection()->query('SELECT 1');
    } catch (\Throwable $throwable) {
        $databaseOk = false;
    }
    $edgeOk = true;
    try {
        \VirtualCinema\BoxOffice\Edge::query('SELECT 1 AS ok');
    } catch (\Throwable $throwable) {
        $edgeOk = false;
    }
    $status = ($databaseOk && $edgeOk) ? 'ok' : 'degraded';
    Response::json([
        'service' => 'boxoffice',
        'version' => '1.0.0',
        'status' => $status,
        'checks' => ['database' => $databaseOk, 'edge' => $edgeOk],
    ], $status === 'ok' ? 200 : 503);
});

$router->get('/', static function (Request $request): never {
    Response::ok([
        'service' => 'boxoffice',
        'version' => '1.0.0',
        'description' => 'Films, showtimes, tickets, wallet, concessions and the resale market.',
        'endpoints' => [
            'GET    /api/v1/movies',
            'GET    /api/v1/movies/{idOrSlug}',
            'GET    /api/v1/showtimes',
            'GET    /api/v1/showtimes/{id}',
            'POST   /api/v1/orders/tickets',
            'GET    /api/v1/orders',
            'GET    /api/v1/orders/{id}',
            'GET    /api/v1/wallet',
            'POST   /api/v1/wallet/topup',
            'GET    /api/v1/wallet/transactions',
            'GET    /api/v1/shop',
            'POST   /api/v1/shop/buy',
            'GET    /api/v1/shop/inventory',
            'GET    /api/v1/market',
            'GET    /api/v1/market/mine',
            'POST   /api/v1/market/listings',
            'POST   /api/v1/market/listings/{id}/buy',
            'DELETE /api/v1/market/listings/{id}',
            'GET    /api/v1/gifts/received',
            'POST   /api/v1/gifts',
        ],
    ]);
});

// Catalog
$router->get('/api/v1/movies', [MoviesController::class, 'index']);
$router->get('/api/v1/movies/{idOrSlug}', [MoviesController::class, 'show']);

// Screenings
$router->get('/api/v1/showtimes', [ShowtimesController::class, 'index']);
$router->get('/api/v1/showtimes/{id}', [ShowtimesController::class, 'show']);

// Tickets and orders
$router->post('/api/v1/orders/tickets', [OrdersController::class, 'buyTickets']);
$router->get('/api/v1/orders', [OrdersController::class, 'index']);
$router->get('/api/v1/orders/{id}', [OrdersController::class, 'show']);

// Wallet
$router->get('/api/v1/wallet', [WalletController::class, 'show']);
$router->post('/api/v1/wallet/topup', [WalletController::class, 'topup']);
$router->get('/api/v1/wallet/transactions', [WalletController::class, 'transactions']);

// Concessions
$router->get('/api/v1/shop', [ShopController::class, 'catalog']);
$router->post('/api/v1/shop/buy', [ShopController::class, 'buy']);
$router->get('/api/v1/shop/inventory', [ShopController::class, 'inventory']);

// Resale market
$router->get('/api/v1/market', [MarketController::class, 'listings']);
$router->get('/api/v1/market/mine', [MarketController::class, 'myListings']);
$router->post('/api/v1/market/listings', [MarketController::class, 'list']);
$router->post('/api/v1/market/listings/{id}/buy', [MarketController::class, 'buy']);
$router->delete('/api/v1/market/listings/{id}', [MarketController::class, 'cancel']);

// Gifts
$router->get('/api/v1/gifts/received', [GiftsController::class, 'received']);
$router->post('/api/v1/gifts', [GiftsController::class, 'send']);

// --- dispatch ---------------------------------------------------------------

$router->dispatch($request);

$elapsedMs = (microtime(true) - $startedAt) * 1000;
header(sprintf('X-Response-Time: %.1fms', $elapsedMs));
