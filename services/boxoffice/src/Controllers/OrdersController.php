<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice\Controllers;

use PDO;
use PDOException;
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
 * Ticket purchase and order history.
 *
 * A ticket purchase is one atomic unit: order row, ledger movement, seat rows.
 * Concurrency is handled by locking the showtime row and by the partial unique
 * index on live seats, not by a read-then-write check in PHP.
 */
final class OrdersController
{
    private const MAX_SEATS_PER_ORDER = 10;

    public static function buyTickets(Request $request): never
    {
        $userId = Auth::userId($request);
        $showtimeId = $request->requiredString('showtimeId', 36);
        $key = $request->idempotencyKey();

        $rawSeats = $request->input('seats');
        if (!is_array($rawSeats) || $rawSeats === []) {
            throw new ValidationError('Choose at least one seat.', ['field' => 'seats']);
        }
        if (count($rawSeats) > self::MAX_SEATS_PER_ORDER) {
            throw new ValidationError(
                'That is more seats than one order can hold.',
                ['field' => 'seats', 'max' => self::MAX_SEATS_PER_ORDER]
            );
        }

        $seats = [];
        foreach ($rawSeats as $seat) {
            if (!is_array($seat) || !isset($seat['row'], $seat['col'])) {
                throw new ValidationError('Each seat needs a row and a column.', ['field' => 'seats']);
            }
            $row = (int) $seat['row'];
            $col = (int) $seat['col'];
            $seats[$row . ':' . $col] = ['row' => $row, 'col' => $col];
        }

        $order = Db::transaction(static function (PDO $pdo) use ($userId, $showtimeId, $seats, $key): array {
            if ($key !== null) {
                $existing = $pdo->prepare(
                    'SELECT id FROM orders WHERE user_id = :user AND idempotency_key = :key'
                );
                $existing->execute(['user' => $userId, 'key' => $key]);
                $orderId = $existing->fetchColumn();
                if (is_string($orderId)) {
                    return ['id' => $orderId, 'replayed' => true];
                }
            }

            $lock = $pdo->prepare(
                'SELECT s.id, s.price_cents, s.currency, s.status, s.seats_total, s.seats_sold,
                        s.starts_at, s.ends_at, r.seat_rows, r.seat_cols
                   FROM showtimes s
                   JOIN rooms r ON r.id = s.room_id
                  WHERE s.id = CAST(:id AS uuid)
                  FOR UPDATE OF s'
            );
            $lock->execute(['id' => $showtimeId]);
            $showtime = $lock->fetch();

            if ($showtime === false) {
                throw new NotFound('That showtime does not exist.');
            }
            if (in_array($showtime['status'], ['cancelled', 'ended'], true)) {
                throw new Conflict('That screening is not on sale.', 'SHOWTIME_CLOSED');
            }

            foreach ($seats as $seat) {
                if ($seat['row'] < 1 || $seat['row'] > (int) $showtime['seat_rows']
                    || $seat['col'] < 1 || $seat['col'] > (int) $showtime['seat_cols']) {
                    throw new ValidationError('That seat is outside the room.', [
                        'row' => $seat['row'],
                        'col' => $seat['col'],
                    ]);
                }
            }

            $price = (int) $showtime['price_cents'];
            $seatCount = count($seats);
            $subtotal = $price * $seatCount;

            $wallet = Ledger::userAccount($pdo, $userId, (string) $showtime['currency']);
            if (Ledger::balance($pdo, $wallet) < $subtotal) {
                throw new PaymentRequired(
                    'Your wallet does not cover these seats.',
                    'INSUFFICIENT_FUNDS',
                    ['requiredCents' => $subtotal]
                );
            }

            $insertOrder = $pdo->prepare(
                'INSERT INTO orders (user_id, kind, status, subtotal_cents, total_cents, currency, idempotency_key)
                 VALUES (:user, \'ticket\', \'pending\', :subtotal, :total, :currency, :key)
                 RETURNING id'
            );
            $insertOrder->execute([
                'user' => $userId,
                'subtotal' => $subtotal,
                'total' => $subtotal,
                'currency' => $showtime['currency'],
                'key' => $key,
            ]);
            $orderId = (string) $insertOrder->fetch()['id'];

            $house = Ledger::systemAccount($pdo, 'house');
            $tx = Ledger::post(
                $pdo,
                'ticket_purchase',
                [
                    ['account' => $wallet, 'amount' => -$subtotal],
                    ['account' => $house, 'amount' => $subtotal],
                ],
                [
                    'idempotencyKey' => $key !== null ? 'ledger:' . $key : null,
                    'memo' => sprintf('%d seat(s) at %s', $seatCount, $showtime['id']),
                    'actorId' => $userId,
                    'orderId' => $orderId,
                ]
            );

            $insertTicket = $pdo->prepare(
                'INSERT INTO tickets (order_id, showtime_id, user_id, seat_row, seat_col, seat_label, qr_token)
                 VALUES (:order, :showtime, :user, :row, :col, :label, :token)'
            );

            try {
                foreach ($seats as $seat) {
                    $insertTicket->execute([
                        'order' => $orderId,
                        'showtime' => $showtimeId,
                        'user' => $userId,
                        'row' => $seat['row'],
                        'col' => $seat['col'],
                        'label' => chr(64 + $seat['row']) . $seat['col'],
                        'token' => bin2hex(random_bytes(20)),
                    ]);
                }
            } catch (PDOException $exception) {
                if (($exception->getCode() === '23505') && str_contains($exception->getMessage(), 'tickets_live_seat')) {
                    throw new Conflict(
                        'Someone took one of those seats first.',
                        'SEAT_TAKEN'
                    );
                }
                throw $exception;
            }

            $pdo->prepare("UPDATE orders SET status = 'paid', ledger_tx_id = :tx WHERE id = :id")
                ->execute(['tx' => $tx['id'], 'id' => $orderId]);

            return ['id' => $orderId, 'replayed' => false];
        });

        $fresh = self::orderDetail($order['id'], $userId);
        Response::created(['order' => $fresh, 'replayed' => $order['replayed']]);
    }

    public static function index(Request $request): never
    {
        $userId = Auth::userId($request);
        $pdo = Db::connection();
        $limit = $request->queryInt('limit', 25, 1, 100);

        $statement = $pdo->prepare(
            "SELECT o.id, o.kind, o.status, o.subtotal_cents, o.fee_cents, o.total_cents, o.currency,
                    o.created_at,
                    (SELECT count(*) FROM tickets t WHERE t.order_id = o.id) AS ticket_count
               FROM orders o
              WHERE o.user_id = :user
              ORDER BY o.created_at DESC
              LIMIT :limit"
        );
        $statement->bindValue(':user', $userId);
        $statement->bindValue(':limit', $limit, PDO::PARAM_INT);
        $statement->execute();

        Response::ok([
            'items' => array_map(static fn (array $row): array => [
                'id' => $row['id'],
                'kind' => $row['kind'],
                'status' => $row['status'],
                'subtotalCents' => (int) $row['subtotal_cents'],
                'feeCents' => (int) $row['fee_cents'],
                'totalCents' => (int) $row['total_cents'],
                'currency' => $row['currency'],
                'createdAt' => $row['created_at'],
                'ticketCount' => (int) $row['ticket_count'],
            ], $statement->fetchAll()),
        ]);
    }

    public static function show(Request $request, string $id): never
    {
        $userId = Auth::userId($request);
        Response::ok(['order' => self::orderDetail($id, $userId, Auth::isStaff($request))]);
    }

    /** @return array<string, mixed> */
    private static function orderDetail(string $orderId, string $userId, bool $staff = false): array
    {
        $pdo = Db::connection();

        $statement = $pdo->prepare(
            'SELECT id, user_id, kind, status, subtotal_cents, fee_cents, total_cents, currency, created_at
               FROM orders WHERE id = CAST(:id AS uuid) LIMIT 1'
        );
        $statement->execute(['id' => $orderId]);
        $order = $statement->fetch();

        if ($order === false) {
            throw new NotFound('That order does not exist.');
        }
        if (!$staff && (string) $order['user_id'] !== $userId) {
            throw new NotFound('That order does not exist.');
        }

        $tickets = $pdo->prepare(
            'SELECT t.id, t.seat_label, t.seat_row, t.seat_col, t.qr_token, t.status,
                    s.starts_at, s.ends_at, m.title, m.slug AS movie_slug, m.accent_hex, m.stream_url,
                    r.name AS room_name, r.kind AS room_kind
               FROM tickets t
               JOIN showtimes s ON s.id = t.showtime_id
               JOIN movies m    ON m.id = s.movie_id
               JOIN rooms r     ON r.id = s.room_id
              WHERE t.order_id = CAST(:id AS uuid)
              ORDER BY t.seat_row, t.seat_col'
        );
        $tickets->execute(['id' => $orderId]);

        return [
            'id' => $order['id'],
            'kind' => $order['kind'],
            'status' => $order['status'],
            'subtotalCents' => (int) $order['subtotal_cents'],
            'feeCents' => (int) $order['fee_cents'],
            'totalCents' => (int) $order['total_cents'],
            'currency' => $order['currency'],
            'createdAt' => $order['created_at'],
            'tickets' => array_map(static fn (array $row): array => [
                'id' => $row['id'],
                'seat' => $row['seat_label'],
                'row' => (int) $row['seat_row'],
                'col' => (int) $row['seat_col'],
                'qrToken' => $row['qr_token'],
                'status' => $row['status'],
                'movie' => $row['title'],
                'movieSlug' => $row['movie_slug'],
                'accentHex' => $row['accent_hex'],
                'streamUrl' => $row['stream_url'],
                'room' => $row['room_name'],
                'roomKind' => $row['room_kind'],
                'startsAt' => $row['starts_at'],
                'endsAt' => $row['ends_at'],
            ], $tickets->fetchAll()),
        ];
    }
}
