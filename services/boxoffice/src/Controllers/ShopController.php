<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice\Controllers;

use PDO;
use VirtualCinema\BoxOffice\Auth;
use VirtualCinema\BoxOffice\Conflict;
use VirtualCinema\BoxOffice\Db;
use VirtualCinema\BoxOffice\Ledger;
use VirtualCinema\BoxOffice\NotFound;
use VirtualCinema\BoxOffice\PaymentRequired;
use VirtualCinema\BoxOffice\Request;
use VirtualCinema\BoxOffice\Response;
use VirtualCinema\BoxOffice\ValidationError;

/**
 * The concession stand: golden popcorn, drinks, flowers, rings.
 *
 * Buying mints a unique inventory instance owned by the buyer, records the
 * order, and moves money to the house. All of that is one transaction.
 */
final class ShopController
{
    private const MAX_QUANTITY = 20;

    public static function catalog(Request $request): never
    {
        $pdo = Db::connection();
        $kind = $request->queryString('kind');

        $sql = 'SELECT id, sku, name, kind, description, glyph, rarity, base_price_cents,
                       is_golden, is_giftable, is_resellable, resale_floor_cents, stock, sort_order
                  FROM catalog_items
                 WHERE active = TRUE';
        if ($kind !== null && $kind !== '') {
            $sql .= ' AND kind = :kind';
        }
        $sql .= ' ORDER BY sort_order ASC, base_price_cents ASC';

        $statement = $pdo->prepare($sql);
        if ($kind !== null && $kind !== '') {
            $statement->bindValue(':kind', $kind);
        }
        $statement->execute();

        Response::ok([
            'items' => array_map([self::class, 'card'], $statement->fetchAll()),
        ]);
    }

    public static function buy(Request $request): never
    {
        $userId = Auth::userId($request);
        $sku = $request->requiredString('sku', 60);
        $quantity = $request->intInput('quantity', 1, self::MAX_QUANTITY);
        $key = $request->idempotencyKey();

        $orderId = Db::transaction(static function (PDO $pdo) use ($userId, $sku, $quantity, $key): string {
            if ($key !== null) {
                $existing = $pdo->prepare(
                    'SELECT id FROM orders WHERE user_id = :user AND idempotency_key = :key'
                );
                $existing->execute(['user' => $userId, 'key' => $key]);
                $found = $existing->fetchColumn();
                if (is_string($found)) {
                    return $found;
                }
            }

            // Lock the catalog row so stock cannot be oversold.
            $item = $pdo->prepare(
                'SELECT id, name, kind, base_price_cents, stock, is_giftable
                   FROM catalog_items
                  WHERE sku = :sku AND active = TRUE
                  FOR UPDATE'
            );
            $item->execute(['sku' => $sku]);
            $catalog = $item->fetch();

            if ($catalog === false) {
                throw new NotFound('That item is not in the shop.');
            }
            if ($catalog['stock'] !== null && (int) $catalog['stock'] < $quantity) {
                throw new Conflict(
                    'There are not enough of those left.',
                    'OUT_OF_STOCK',
                    ['remaining' => (int) $catalog['stock']]
                );
            }

            $unit = (int) $catalog['base_price_cents'];
            $subtotal = $unit * $quantity;

            $wallet = Ledger::userAccount($pdo, $userId);
            if (Ledger::balance($pdo, $wallet) < $subtotal) {
                throw new PaymentRequired(
                    'Your wallet does not cover that order.',
                    'INSUFFICIENT_FUNDS',
                    ['requiredCents' => $subtotal]
                );
            }

            $insertOrder = $pdo->prepare(
                "INSERT INTO orders (user_id, kind, status, subtotal_cents, total_cents, currency, idempotency_key)
                 VALUES (:user, 'shop', 'paid', :subtotal, :subtotal, 'USD', :key)
                 RETURNING id"
            );
            $insertOrder->execute(['user' => $userId, 'subtotal' => $subtotal, 'key' => $key]);
            $orderId = (string) $insertOrder->fetch()['id'];

            $house = Ledger::systemAccount($pdo, 'house');
            $tx = Ledger::post(
                $pdo,
                'shop_purchase',
                [
                    ['account' => $wallet, 'amount' => -$subtotal],
                    ['account' => $house, 'amount' => $subtotal],
                ],
                [
                    'idempotencyKey' => $key !== null ? 'ledger:shop:' . $key : null,
                    'memo' => sprintf('%dx %s', $quantity, $catalog['name']),
                    'actorId' => $userId,
                    'orderId' => $orderId,
                ]
            );

            $insertInstance = $pdo->prepare(
                "INSERT INTO inventory_items
                    (catalog_item_id, owner_id, serial, acquired_via, status, acquired_for_cents, order_id)
                 VALUES (:catalog, :owner, :serial, 'purchase', 'held', :price, :order)"
            );
            for ($i = 0; $i < $quantity; $i++) {
                $insertInstance->execute([
                    'catalog' => $catalog['id'],
                    'owner' => $userId,
                    'serial' => strtoupper(substr($sku, 0, 6)) . '-' . bin2hex(random_bytes(6)),
                    'price' => $unit,
                    'order' => $orderId,
                ]);
            }

            if ($catalog['stock'] !== null) {
                $pdo->prepare('UPDATE catalog_items SET stock = stock - :qty WHERE id = :id')
                    ->execute(['qty' => $quantity, 'id' => $catalog['id']]);
            }

            $pdo->prepare('UPDATE orders SET ledger_tx_id = :tx WHERE id = :id')
                ->execute(['tx' => $tx['id'], 'id' => $orderId]);

            return $orderId;
        });

        $pdo = Db::connection();
        $wallet = Ledger::userAccount($pdo, $userId);

        Response::created([
            'orderId' => $orderId,
            'wallet' => [
                'accountId' => $wallet,
                'balanceCents' => Ledger::balance($pdo, $wallet),
                'currency' => 'USD',
            ],
        ]);
    }

    /** Everything this user owns, grouped by catalog item. */
    public static function inventory(Request $request): never
    {
        $userId = Auth::userId($request);
        $pdo = Db::connection();

        $statement = $pdo->prepare(
            'SELECT i.id, i.serial, i.status, i.acquired_via, i.acquired_for_cents, i.created_at,
                    c.sku, c.name, c.kind, c.glyph, c.rarity, c.base_price_cents,
                    c.is_giftable, c.is_resellable, c.resale_floor_cents
               FROM inventory_items i
               JOIN catalog_items c ON c.id = i.catalog_item_id
              WHERE i.owner_id = :user
              ORDER BY i.created_at DESC'
        );
        $statement->execute(['user' => $userId]);

        $items = array_map(static fn (array $row): array => [
            'id' => $row['id'],
            'serial' => $row['serial'],
            'status' => $row['status'],
            'acquiredVia' => $row['acquired_via'],
            'acquiredForCents' => (int) $row['acquired_for_cents'],
            'createdAt' => $row['created_at'],
            'catalog' => self::card($row),
        ], $statement->fetchAll());

        Response::ok(['items' => $items]);
    }

    /** @param array<string, mixed> $row */
    public static function card(array $row): array
    {
        return [
            'id' => $row['id'] ?? null,
            'sku' => $row['sku'],
            'name' => $row['name'],
            'kind' => $row['kind'],
            'description' => $row['description'] ?? '',
            'glyph' => $row['glyph'] ?? '🍿',
            'rarity' => $row['rarity'] ?? 'standard',
            'priceCents' => (int) $row['base_price_cents'],
            'isGolden' => (bool) ($row['is_golden'] ?? false),
            'isGiftable' => (bool) ($row['is_giftable'] ?? true),
            'isResellable' => (bool) ($row['is_resellable'] ?? true),
            'resaleFloorCents' => (int) ($row['resale_floor_cents'] ?? 0),
            'stock' => isset($row['stock']) && $row['stock'] !== null ? (int) $row['stock'] : null,
        ];
    }
}
