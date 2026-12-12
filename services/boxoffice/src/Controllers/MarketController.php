<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice\Controllers;

use PDO;
use VirtualCinema\BoxOffice\Auth;
use VirtualCinema\BoxOffice\Config;
use VirtualCinema\BoxOffice\Conflict;
use VirtualCinema\BoxOffice\Db;
use VirtualCinema\BoxOffice\Forbidden;
use VirtualCinema\BoxOffice\Ledger;
use VirtualCinema\BoxOffice\NotFound;
use VirtualCinema\BoxOffice\PaymentRequired;
use VirtualCinema\BoxOffice\Request;
use VirtualCinema\BoxOffice\Response;
use VirtualCinema\BoxOffice\ValidationError;

/**
 * The resale market for owned items — the golden popcorn exchange.
 *
 * A sale moves the buyer's money to the seller minus a house fee, transfers the
 * inventory instance, and closes the listing. The database triggers own the
 * inventory side; this class only orchestrates.
 */
final class MarketController
{
    private const MAX_PRICE_CENTS = 5_000_00;

    public static function listings(Request $request): never
    {
        $pdo = Db::connection();
        $kind = $request->queryString('kind');
        $limit = $request->queryInt('limit', 30, 1, 100);

        $sql = 'SELECT l.id, l.price_cents, l.created_at, l.expires_at,
                       i.serial, i.status AS item_status,
                       c.sku, c.name, c.kind, c.glyph, c.rarity, c.base_price_cents,
                       c.is_golden, c.is_giftable, c.is_resellable, c.resale_floor_cents,
                       u.handle AS seller_handle, u.display_name AS seller_name
                  FROM market_listings l
                  JOIN inventory_items i ON i.id = l.inventory_item_id
                  JOIN catalog_items c   ON c.id = i.catalog_item_id
                  JOIN users u           ON u.id = l.seller_id
                 WHERE l.status = \'open\'
                   AND (l.expires_at IS NULL OR l.expires_at > now())';
        if ($kind !== null && $kind !== '') {
            $sql .= ' AND c.kind = :kind';
        }
        $sql .= ' ORDER BY l.created_at DESC LIMIT :limit';

        $statement = $pdo->prepare($sql);
        if ($kind !== null && $kind !== '') {
            $statement->bindValue(':kind', $kind);
        }
        $statement->bindValue(':limit', $limit, PDO::PARAM_INT);
        $statement->execute();

        Response::ok([
            'items' => array_map(static fn (array $row): array => [
                'id' => $row['id'],
                'priceCents' => (int) $row['price_cents'],
                'seller' => ['handle' => $row['seller_handle'], 'displayName' => $row['seller_name']],
                'createdAt' => $row['created_at'],
                'expiresAt' => $row['expires_at'],
                'serial' => $row['serial'],
                'catalog' => ShopController::card($row),
            ], $statement->fetchAll()),
        ]);
    }

    public static function myListings(Request $request): never
    {
        $userId = Auth::userId($request);
        $pdo = Db::connection();

        $statement = $pdo->prepare(
            'SELECT l.id, l.price_cents, l.status, l.created_at, l.sold_at,
                    i.serial, c.name, c.kind, c.glyph
               FROM market_listings l
               JOIN inventory_items i ON i.id = l.inventory_item_id
               JOIN catalog_items c   ON c.id = i.catalog_item_id
              WHERE l.seller_id = :user
              ORDER BY l.created_at DESC'
        );
        $statement->execute(['user' => $userId]);

        Response::ok([
            'items' => array_map(static fn (array $row): array => [
                'id' => $row['id'],
                'priceCents' => (int) $row['price_cents'],
                'status' => $row['status'],
                'serial' => $row['serial'],
                'name' => $row['name'],
                'kind' => $row['kind'],
                'glyph' => $row['glyph'],
                'createdAt' => $row['created_at'],
                'soldAt' => $row['sold_at'],
            ], $statement->fetchAll()),
        ]);
    }

    public static function list(Request $request): never
    {
        $userId = Auth::userId($request);
        $inventoryItemId = $request->requiredString('inventoryItemId', 36);
        $price = $request->intInput('priceCents', 1, self::MAX_PRICE_CENTS);

        $listingId = Db::transaction(static function (PDO $pdo) use ($userId, $inventoryItemId, $price): string {
            $owns = $pdo->prepare(
                "SELECT id, status FROM inventory_items
                  WHERE id = CAST(:id AS uuid) AND owner_id = :user
                  FOR UPDATE"
            );
            $owns->execute(['id' => $inventoryItemId, 'user' => $userId]);
            $item = $owns->fetch();

            if ($item === false) {
                throw new NotFound('You do not own that item.');
            }
            if ($item['status'] !== 'held') {
                throw new Conflict('That item cannot be listed right now.', 'NOT_LISTABLE', [
                    'status' => $item['status'],
                ]);
            }

            $insert = $pdo->prepare(
                "INSERT INTO market_listings (inventory_item_id, seller_id, price_cents, status)
                 VALUES (CAST(:item AS uuid), :seller, :price, 'open')
                 RETURNING id"
            );
            $insert->execute(['item' => $inventoryItemId, 'seller' => $userId, 'price' => $price]);

            return (string) $insert->fetch()['id'];
        });

        Response::created([
            'listingId' => $listingId,
            'message' => 'Listed on the market.',
        ]);
    }

    public static function cancel(Request $request, string $listingId): never
    {
        $userId = Auth::userId($request);

        Db::transaction(static function (PDO $pdo) use ($userId, $listingId): void {
            $statement = $pdo->prepare(
                "SELECT id, seller_id, status FROM market_listings
                  WHERE id = CAST(:id AS uuid) FOR UPDATE"
            );
            $statement->execute(['id' => $listingId]);
            $listing = $statement->fetch();

            if ($listing === false) {
                throw new NotFound('That listing does not exist.');
            }
            if ((string) $listing['seller_id'] !== $userId) {
                throw new Forbidden('That is not your listing.');
            }
            if ($listing['status'] !== 'open') {
                throw new Conflict('That listing is no longer open.', 'LISTING_CLOSED');
            }

            $pdo->prepare("UPDATE market_listings SET status = 'cancelled' WHERE id = CAST(:id AS uuid)")
                ->execute(['id' => $listingId]);
        });

        Response::ok(['message' => 'Listing withdrawn. The item is back in your inventory.']);
    }

    public static function buy(Request $request, string $listingId): never
    {
        $buyerId = Auth::userId($request);
        $key = $request->idempotencyKey();
        $feeBps = Config::int('MARKET_FEE_BPS', 500);

        Db::transaction(static function (PDO $pdo) use ($buyerId, $listingId, $key, $feeBps): void {
            $statement = $pdo->prepare(
                "SELECT l.id, l.seller_id, l.price_cents, l.status, i.id AS item_id, i.serial,
                        c.name AS item_name
                   FROM market_listings l
                   JOIN inventory_items i ON i.id = l.inventory_item_id
                   JOIN catalog_items c   ON c.id = i.catalog_item_id
                  WHERE l.id = CAST(:id AS uuid)
                  FOR UPDATE OF l"
            );
            $statement->execute(['id' => $listingId]);
            $listing = $statement->fetch();

            if ($listing === false) {
                throw new NotFound('That listing does not exist.');
            }
            if ($listing['status'] !== 'open') {
                throw new Conflict('Someone got there first. That listing is closed.', 'LISTING_CLOSED');
            }
            if ((string) $listing['seller_id'] === $buyerId) {
                throw new Conflict('You cannot buy your own listing.', 'SELF_PURCHASE');
            }

            $price = (int) $listing['price_cents'];
            $fee = Ledger::fee($price, $feeBps);
            $sellerProceeds = $price - $fee;

            $buyerWallet = Ledger::userAccount($pdo, $buyerId);
            if (Ledger::balance($pdo, $buyerWallet) < $price) {
                throw new PaymentRequired(
                    'Your wallet does not cover that purchase.',
                    'INSUFFICIENT_FUNDS',
                    ['requiredCents' => $price]
                );
            }
            $sellerWallet = Ledger::userAccount($pdo, (string) $listing['seller_id']);
            $house = Ledger::systemAccount($pdo, 'house');

            $insertOrder = $pdo->prepare(
                "INSERT INTO orders (user_id, kind, status, subtotal_cents, fee_cents, total_cents, currency, idempotency_key)
                 VALUES (:user, 'market', 'paid', :subtotal, :fee, :total, 'USD', :key)
                 RETURNING id"
            );
            $insertOrder->execute([
                'user' => $buyerId,
                'subtotal' => $price,
                'fee' => $fee,
                'total' => $price,
                'key' => $key,
            ]);
            $orderId = (string) $insertOrder->fetch()['id'];

            $postings = [
                ['account' => $buyerWallet, 'amount' => -$price],
                ['account' => $sellerWallet, 'amount' => $sellerProceeds],
            ];
            if ($fee > 0) {
                $postings[] = ['account' => $house, 'amount' => $fee];
            }

            $tx = Ledger::post($pdo, 'market_purchase', $postings, [
                'idempotencyKey' => $key !== null ? 'ledger:market:' . $key : null,
                'memo' => 'Resale: ' . $listing['item_name'],
                'actorId' => $buyerId,
                'orderId' => $orderId,
            ]);

            // The trigger moves the item to the buyer when the listing is sold.
            $pdo->prepare(
                "UPDATE market_listings
                    SET status = 'sold', buyer_id = :buyer, sold_at = now()
                  WHERE id = CAST(:id AS uuid)"
            )->execute(['buyer' => $buyerId, 'id' => $listingId]);

            $pdo->prepare('UPDATE orders SET ledger_tx_id = :tx WHERE id = :id')
                ->execute(['tx' => $tx['id'], 'id' => $orderId]);
        });

        $pdo = Db::connection();
        $wallet = Ledger::userAccount($pdo, $buyerId);

        Response::created([
            'message' => 'Sold. The item is now yours.',
            'wallet' => [
                'accountId' => $wallet,
                'balanceCents' => Ledger::balance($pdo, $wallet),
                'currency' => 'USD',
            ],
        ]);
    }
}
