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
 * Gifting. Send flowers, rings or golden popcorn to someone in your party.
 *
 * Two ways to send:
 *   * from your inventory (inventoryItemId) — you already own it
 *   * straight from the shop (sku)            — bought and handed over in one step
 *
 * The database trigger moves ownership; this class only builds the gift and,
 * when needed, the purchase that funds it.
 */
final class GiftsController
{
    public static function send(Request $request): never
    {
        $fromUserId = Auth::userId($request);
        $recipient = self::resolveRecipient($request, $fromUserId);
        $key = $request->idempotencyKey();
        $message = mb_substr((string) $request->input('message', ''), 0, 280);
        $partyId = $request->input('partyId');
        $partyId = is_string($partyId) && $partyId !== '' ? $partyId : null;

        $inventoryItemId = $request->input('inventoryItemId');
        $sku = $request->input('sku');

        $giftId = Db::transaction(static function (PDO $pdo) use (
            $fromUserId,
            $recipient,
            $key,
            $message,
            $partyId,
            $inventoryItemId,
            $sku
        ): string {
            if (is_string($inventoryItemId) && $inventoryItemId !== '') {
                $catalogItemId = self::verifyOwnership($pdo, $fromUserId, $inventoryItemId);
            } elseif (is_string($sku) && $sku !== '') {
                [$catalogItemId, $inventoryItemId] = self::buyForGift($pdo, $fromUserId, $sku, $key);
            } else {
                throw new ValidationError(
                    'Choose an item to send, from your inventory or the shop.',
                    ['field' => 'inventoryItemId|sku']
                );
            }

            $giftable = $pdo->prepare('SELECT is_giftable FROM catalog_items WHERE id = CAST(:id AS uuid)');
            $giftable->execute(['id' => $catalogItemId]);
            if (!$giftable->fetchColumn()) {
                throw new Conflict('That item cannot be gifted.', 'NOT_GIFTABLE');
            }

            $insert = $pdo->prepare(
                'INSERT INTO gifts
                    (from_user_id, to_user_id, inventory_item_id, catalog_item_id, party_id, message)
                 VALUES (:from, :to, CAST(:item AS uuid), CAST(:catalog AS uuid), CAST(:party AS uuid), :message)
                 RETURNING id'
            );
            $insert->execute([
                'from' => $fromUserId,
                'to' => $recipient,
                'item' => $inventoryItemId,
                'catalog' => $catalogItemId,
                'party' => $partyId,
                'message' => $message,
            ]);

            return (string) $insert->fetch()['id'];
        });

        Response::created([
            'giftId' => $giftId,
            'message' => 'Gift sent.',
        ]);
    }

    public static function received(Request $request): never
    {
        $userId = Auth::userId($request);
        $pdo = Db::connection();

        $statement = $pdo->prepare(
            'SELECT g.id, g.message, g.party_id, g.created_at,
                    c.name, c.kind, c.glyph, c.rarity,
                    u.handle AS from_handle, u.display_name AS from_name
               FROM gifts g
               JOIN catalog_items c ON c.id = g.catalog_item_id
               JOIN users u         ON u.id = g.from_user_id
              WHERE g.to_user_id = :user
              ORDER BY g.created_at DESC
              LIMIT 50'
        );
        $statement->execute(['user' => $userId]);

        Response::ok([
            'items' => array_map(static fn (array $row): array => [
                'id' => $row['id'],
                'message' => $row['message'],
                'partyId' => $row['party_id'],
                'createdAt' => $row['created_at'],
                'catalog' => [
                    'name' => $row['name'],
                    'kind' => $row['kind'],
                    'glyph' => $row['glyph'],
                    'rarity' => $row['rarity'],
                ],
                'from' => [
                    'handle' => $row['from_handle'],
                    'displayName' => $row['from_name'],
                ],
            ], $statement->fetchAll()),
        ]);
    }

    /**
     * @return string catalog_item_id
     */
    private static function verifyOwnership(PDO $pdo, string $userId, string $inventoryItemId): string
    {
        $statement = $pdo->prepare(
            'SELECT catalog_item_id, status
               FROM inventory_items
              WHERE id = CAST(:id AS uuid) AND owner_id = :owner
              FOR UPDATE'
        );
        $statement->execute(['id' => $inventoryItemId, 'owner' => $userId]);
        $item = $statement->fetch();

        if ($item === false) {
            throw new NotFound('You do not own that item.');
        }
        if ($item['status'] !== 'held') {
            throw new Conflict('That item cannot be gifted right now.', 'NOT_GIFTABLE', [
                'status' => $item['status'],
            ]);
        }
        return (string) $item['catalog_item_id'];
    }

    /**
     * Buy an item at shop price and return [catalogId, inventoryId].
     *
     * @return array{0: string, 1: string}
     */
    private static function buyForGift(PDO $pdo, string $userId, string $sku, ?string $key): array
    {
        $item = $pdo->prepare(
            'SELECT id, name, base_price_cents, stock, is_giftable
               FROM catalog_items
              WHERE sku = :sku AND active = TRUE
              FOR UPDATE'
        );
        $item->execute(['sku' => $sku]);
        $catalog = $item->fetch();

        if ($catalog === false) {
            throw new NotFound('That item is not in the shop.');
        }
        if (!$catalog['is_giftable']) {
            throw new Conflict('That item cannot be gifted.', 'NOT_GIFTABLE');
        }
        if ($catalog['stock'] !== null && (int) $catalog['stock'] < 1) {
            throw new Conflict('That item is out of stock.', 'OUT_OF_STOCK');
        }

        $price = (int) $catalog['base_price_cents'];
        $wallet = Ledger::userAccount($pdo, $userId);
        if (Ledger::balance($pdo, $wallet) < $price) {
            throw new PaymentRequired('Your wallet does not cover that gift.', 'INSUFFICIENT_FUNDS', [
                'requiredCents' => $price,
            ]);
        }

        $house = Ledger::systemAccount($pdo, 'house');
        Ledger::post(
            $pdo,
            'shop_purchase',
            [
                ['account' => $wallet, 'amount' => -$price],
                ['account' => $house, 'amount' => $price],
            ],
            [
                'idempotencyKey' => $key !== null ? 'ledger:gift:' . $key : null,
                'memo' => 'Gift purchase: ' . $catalog['name'],
                'actorId' => $userId,
            ]
        );

        $serial = strtoupper(substr($sku, 0, 6)) . '-' . bin2hex(random_bytes(6));
        $insert = $pdo->prepare(
            "INSERT INTO inventory_items
                (catalog_item_id, owner_id, serial, acquired_via, status, acquired_for_cents)
             VALUES (CAST(:catalog AS uuid), :owner, :serial, 'purchase', 'held', :price)
             RETURNING id"
        );
        $insert->execute([
            'catalog' => $catalog['id'],
            'owner' => $userId,
            'serial' => $serial,
            'price' => $price,
        ]);
        $inventoryId = (string) $insert->fetch()['id'];

        if ($catalog['stock'] !== null) {
            $pdo->prepare('UPDATE catalog_items SET stock = stock - 1 WHERE id = CAST(:id AS uuid)')
                ->execute(['id' => $catalog['id']]);
        }

        return [(string) $catalog['id'], $inventoryId];
    }

    private static function resolveRecipient(Request $request, string $fromUserId): string
    {
        $pdo = Db::connection();

        $toUserId = $request->input('toUserId');
        if (is_string($toUserId) && $toUserId !== '') {
            if ($toUserId === $fromUserId) {
                throw new ValidationError('You cannot send a gift to yourself.');
            }
            return $toUserId;
        }

        $toHandle = $request->input('toHandle');
        if (is_string($toHandle) && $toHandle !== '') {
            $statement = $pdo->prepare('SELECT id FROM users WHERE handle = :handle');
            $statement->execute(['handle' => strtolower(trim($toHandle))]);
            $found = $statement->fetchColumn();
            if (!is_string($found)) {
                throw new NotFound('No one here goes by that handle.');
            }
            if ($found === $fromUserId) {
                throw new ValidationError('You cannot send a gift to yourself.');
            }
            return $found;
        }

        throw new ValidationError('Tell us who the gift is for.', ['field' => 'toUserId|toHandle']);
    }
}
