<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice\Controllers;

use PDO;
use VirtualCinema\BoxOffice\Db;
use VirtualCinema\BoxOffice\Edge;
use VirtualCinema\BoxOffice\NotFound;
use VirtualCinema\BoxOffice\Request;
use VirtualCinema\BoxOffice\Response;

/**
 * Film catalog and search.
 *
 * Search is Postgres full-text with a trigram fallback for typos, cached for a
 * minute in Turso so repeat queries are served from the edge.
 */
final class MoviesController
{
    private const CACHE_TTL_SECONDS = 60;

    public static function index(Request $request): never
    {
        $query = trim((string) $request->queryString('query', ''));
        $query = mb_substr($query, 0, 80);
        $genre = trim((string) $request->queryString('genre', ''));
        $sort = (string) $request->queryString('sort', $query === '' ? 'featured' : 'relevance');
        $limit = $request->queryInt('limit', 24, 1, 48);
        $page = $request->queryInt('page', 1, 1, 200);
        $offset = ($page - 1) * $limit;

        $cacheKey = sprintf(
            'movies:v1:%s:%s:%s:%d:%d',
            md5($query),
            md5($genre),
            $sort,
            $limit,
            $page
        );

        try {
            $cached = Edge::getCache($cacheKey);
            if ($cached !== null) {
                $decoded = json_decode($cached, true);
                if (is_array($decoded)) {
                    // The stored payload recorded cached=false when it was built;
                    // overwrite it rather than relying on a union that keeps the
                    // stored value.
                    $decoded['cached'] = true;
                    Response::ok($decoded);
                }
            }
        } catch (\Throwable $throwable) {
            error_log('[boxoffice] search cache read failed: ' . $throwable->getMessage());
        }

        $payload = self::search($query, $genre, $sort, $limit, $offset);
        $payload['page'] = $page;
        $payload['limit'] = $limit;
        $payload['cached'] = false;

        try {
            Edge::putCache($cacheKey, json_encode($payload, JSON_UNESCAPED_SLASHES) ?: '{}', self::CACHE_TTL_SECONDS);
        } catch (\Throwable $throwable) {
            error_log('[boxoffice] search cache write failed: ' . $throwable->getMessage());
        }

        Response::ok($payload);
    }

    /** @return array<string, mixed> */
    private static function search(string $query, string $genre, string $sort, int $limit, int $offset): array
    {
        $pdo = Db::connection();

        $orderBy = match ($sort) {
            'newest' => 'matched.release_year DESC, matched.title ASC',
            'rating' => 'matched.critic_score DESC NULLS LAST, matched.title ASC',
            'title' => 'matched.title ASC',
            'runtime' => 'matched.runtime_minutes ASC, matched.title ASC',
            'featured' => 'matched.is_featured DESC, (matched.stream_url IS NOT NULL) DESC, matched.release_year DESC, matched.title ASC',
            default => $query === ''
                ? 'matched.is_featured DESC, (matched.stream_url IS NOT NULL) DESC, matched.release_year DESC, matched.title ASC'
                : 'rank DESC NULLS LAST, matched.title ASC',
        };

        $sql = "
            WITH matched AS (
                SELECT m.*,
                       CASE WHEN ? = '' THEN 0
                            ELSE ts_rank(m.search_vector, websearch_to_tsquery('english', ?))
                       END AS rank
                  FROM movies m
                 WHERE (
                        ? = ''
                        OR m.search_vector @@ websearch_to_tsquery('english', ?)
                        OR m.title ILIKE ?
                        OR m.synopsis ILIKE ?
                       )
                   AND (
                        ? = ''
                        OR EXISTS (
                            SELECT 1 FROM movie_genres mg
                              JOIN genres g ON g.id = mg.genre_id
                             WHERE mg.movie_id = m.id AND g.slug = ?
                        )
                       )
            )
            SELECT matched.*,
                   coalesce(
                       (SELECT json_agg(g.slug ORDER BY g.slug)
                          FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id
                         WHERE mg.movie_id = matched.id),
                       '[]'::json
                   ) AS genres
              FROM matched
             ORDER BY {$orderBy}
             LIMIT ? OFFSET ?
        ";

        $like = '%' . $query . '%';
        $statement = $pdo->prepare($sql);
        $position = 1;
        $statement->bindValue($position++, $query, PDO::PARAM_STR);
        $statement->bindValue($position++, $query, PDO::PARAM_STR);
        $statement->bindValue($position++, $query, PDO::PARAM_STR);
        $statement->bindValue($position++, $query, PDO::PARAM_STR);
        $statement->bindValue($position++, $like, PDO::PARAM_STR);
        $statement->bindValue($position++, $like, PDO::PARAM_STR);
        $statement->bindValue($position++, $genre, PDO::PARAM_STR);
        $statement->bindValue($position++, $genre, PDO::PARAM_STR);
        $statement->bindValue($position++, $limit + 1, PDO::PARAM_INT);
        $statement->bindValue($position++, $offset, PDO::PARAM_INT);
        $statement->execute();

        $rows = $statement->fetchAll();
        $hasMore = count($rows) > $limit;
        if ($hasMore) {
            $rows = array_slice($rows, 0, $limit);
        }

        return [
            'items' => array_map([self::class, 'card'], $rows),
            'hasMore' => $hasMore,
            'query' => $query,
            'genre' => $genre,
            'sort' => $sort,
        ];
    }

    public static function show(Request $request, string $identifier): never
    {
        $pdo = Db::connection();

        $isUuid = preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $identifier) === 1;

        $statement = $pdo->prepare(
            'SELECT m.*,
                    coalesce(
                        (SELECT json_agg(g.slug ORDER BY g.slug)
                           FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id
                          WHERE mg.movie_id = m.id),
                        \'[]\'::json
                    ) AS genres
               FROM movies m
              WHERE ' . ($isUuid ? 'm.id = CAST(:key AS uuid)' : 'm.slug = :key') . '
              LIMIT 1'
        );
        $statement->execute(['key' => $identifier]);
        $movie = $statement->fetch();

        if ($movie === false) {
            throw new NotFound('That film is not in the catalog.');
        }

        $showtimes = $pdo->prepare(
            "SELECT s.id, s.starts_at, s.price_cents, s.currency, s.seats_total, s.seats_sold, s.status,
                    r.id AS room_id, r.name AS room_name, r.kind AS room_kind,
                    (s.seats_total - s.seats_sold) AS seats_remaining
               FROM showtimes s
               JOIN rooms r ON r.id = s.room_id
              WHERE s.movie_id = :movie AND s.status IN ('scheduled', 'live')
                AND s.ends_at > now()
              ORDER BY s.starts_at ASC"
        );
        $showtimes->execute(['movie' => $movie['id']]);

        Response::ok([
            'movie' => self::card($movie) + ['synopsisFull' => $movie['synopsis']],
            'showtimes' => array_map([ShowtimesController::class, 'format'], $showtimes->fetchAll()),
        ]);
    }

    /** @param array<string, mixed> $row */
    public static function card(array $row): array
    {
        $genres = json_decode((string) ($row['genres'] ?? '[]'), true);

        return [
            'id' => $row['id'],
            'slug' => $row['slug'],
            'title' => $row['title'],
            'tagline' => $row['tagline'],
            'synopsis' => mb_strimwidth((string) $row['synopsis'], 0, 220, '…'),
            'releaseYear' => (int) $row['release_year'],
            'runtimeMinutes' => (int) $row['runtime_minutes'],
            'ageRating' => $row['age_rating'],
            'criticScore' => $row['critic_score'] === null ? null : (int) $row['critic_score'],
            'posterKey' => $row['poster_key'],
            'backdropKey' => $row['backdrop_key'],
            'accentHex' => $row['accent_hex'],
            'streamUrl' => $row['stream_url'] ?? null,
            'director' => $row['director'] ?? null,
            'country' => $row['country'] ?? null,
            'language' => $row['language'] ?? null,
            'originalTitle' => $row['original_title'] ?? null,
            'isFeatured' => (bool) $row['is_featured'],
            'genres' => is_array($genres) ? $genres : [],
        ];
    }
}
