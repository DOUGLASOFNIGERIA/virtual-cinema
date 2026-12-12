<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice\Controllers;

use VirtualCinema\BoxOffice\Db;
use VirtualCinema\BoxOffice\NotFound;
use VirtualCinema\BoxOffice\Request;
use VirtualCinema\BoxOffice\Response;

/** Showtimes and seat maps. Reads only — purchases live in OrdersController. */
final class ShowtimesController
{
    public static function index(Request $request): never
    {
        $pdo = Db::connection();
        $movieId = $request->queryString('movieId');
        $limit = $request->queryInt('limit', 40, 1, 100);

        $sql = "
            SELECT s.id, s.starts_at, s.price_cents, s.currency, s.seats_total, s.seats_sold, s.status,
                   r.id AS room_id, r.name AS room_name, r.kind AS room_kind,
                   (s.seats_total - s.seats_sold) AS seats_remaining,
                   m.id AS movie_id, m.slug AS movie_slug, m.title, m.runtime_minutes,
                   m.age_rating, m.accent_hex, m.poster_key, m.is_featured
              FROM showtimes s
              JOIN rooms r  ON r.id = s.room_id
              JOIN movies m ON m.id = s.movie_id
             WHERE s.status IN ('scheduled', 'live')
               AND s.ends_at > now()
               " . ($movieId !== null && $movieId !== '' ? 'AND (m.id::text = :movie OR m.slug = :movie)' : '') . "
             ORDER BY s.starts_at ASC
             LIMIT :limit
        ";

        $statement = $pdo->prepare($sql);
        if ($movieId !== null && $movieId !== '') {
            $statement->bindValue(':movie', $movieId);
        }
        $statement->bindValue(':limit', $limit, \PDO::PARAM_INT);
        $statement->execute();

        Response::ok(['items' => array_map([self::class, 'format'], $statement->fetchAll())]);
    }

    public static function show(Request $request, string $id): never
    {
        $pdo = Db::connection();

        $statement = $pdo->prepare(
            "SELECT s.id, s.starts_at, s.ends_at, s.price_cents, s.currency, s.seats_total, s.seats_sold,
                    s.status, r.id AS room_id, r.name AS room_name, r.kind AS room_kind,
                    r.seat_rows, r.seat_cols, r.stream_url,
                    m.id AS movie_id, m.slug AS movie_slug, m.title, m.runtime_minutes, m.age_rating,
                    m.accent_hex, m.poster_key, m.tagline,
                    (s.seats_total - s.seats_sold) AS seats_remaining
               FROM showtimes s
               JOIN rooms r  ON r.id = s.room_id
               JOIN movies m ON m.id = s.movie_id
              WHERE s.id = CAST(:id AS uuid)
              LIMIT 1"
        );
        $statement->execute(['id' => $id]);
        $showtime = $statement->fetch();

        if ($showtime === false) {
            throw new NotFound('That showtime does not exist.');
        }

        // Taken seats for the map.
        $taken = $pdo->prepare(
            "SELECT seat_row, seat_col FROM tickets
              WHERE showtime_id = CAST(:id AS uuid) AND status IN ('valid', 'used')"
        );
        $taken->execute(['id' => $id]);

        $blocked = [];
        foreach ($taken->fetchAll() as $row) {
            $blocked[] = ((int) $row['seat_row']) . ':' . ((int) $row['seat_col']);
        }

        $rows = (int) $showtime['seat_rows'];
        $cols = (int) $showtime['seat_cols'];
        $seatMap = [];
        for ($r = 1; $r <= $rows; $r++) {
            $line = [];
            for ($c = 1; $c <= $cols; $c++) {
                // A central aisle every four columns, for a real-looking cinema.
                $line[] = [
                    'row' => $r,
                    'col' => $c,
                    'label' => chr(64 + $r) . $c,
                    'blocked' => in_array($r . ':' . $c, $blocked, true),
                    'aisleAfter' => $c % 4 === 0 && $c !== $cols,
                ];
            }
            $seatMap[] = ['row' => $r, 'label' => chr(64 + $r), 'seats' => $line];
        }

        Response::ok([
            'showtime' => self::format($showtime) + [
                'endsAt' => $showtime['ends_at'],
                'seatMap' => $seatMap,
                'streamUrl' => $showtime['stream_url'],
                'movie' => [
                    'id' => $showtime['movie_id'],
                    'slug' => $showtime['movie_slug'],
                    'title' => $showtime['title'],
                    'tagline' => $showtime['tagline'],
                    'accentHex' => $showtime['accent_hex'],
                    'posterKey' => $showtime['poster_key'],
                    'ageRating' => $showtime['age_rating'],
                ],
            ],
        ]);
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    public static function format(array $row): array
    {
        $formatted = [
            'id' => $row['id'],
            'startsAt' => $row['starts_at'],
            'priceCents' => (int) $row['price_cents'],
            'currency' => $row['currency'],
            'seatsTotal' => (int) $row['seats_total'],
            'seatsSold' => (int) $row['seats_sold'],
            'seatsRemaining' => (int) $row['seats_remaining'],
            'status' => $row['status'],
            'room' => [
                'id' => $row['room_id'] ?? null,
                'name' => $row['room_name'] ?? null,
                'kind' => $row['room_kind'] ?? null,
            ],
        ];

        if (isset($row['movie_id'])) {
            $formatted['movie'] = [
                'id' => $row['movie_id'],
                'slug' => $row['movie_slug'] ?? null,
                'title' => $row['title'] ?? null,
                'runtimeMinutes' => isset($row['runtime_minutes']) ? (int) $row['runtime_minutes'] : null,
                'ageRating' => $row['age_rating'] ?? null,
                'accentHex' => $row['accent_hex'] ?? null,
                'posterKey' => $row['poster_key'] ?? null,
                'isFeatured' => isset($row['is_featured']) ? (bool) $row['is_featured'] : null,
            ];
        }

        return $formatted;
    }
}
