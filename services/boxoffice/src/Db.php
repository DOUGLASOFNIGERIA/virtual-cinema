<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

use PDO;
use PDOException;

/** Thin PDO holder. One connection per request. */
final class Db
{
    private static ?PDO $pdo = null;

    public static function connection(): PDO
    {
        if (self::$pdo instanceof PDO) {
            return self::$pdo;
        }

        try {
            $pdo = new PDO(Config::databaseDsn(), null, null, [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ]);
        } catch (PDOException $exception) {
            throw new ServiceUnavailable('The box office database is unavailable.', [
                'detail' => Config::isProduction() ? null : $exception->getMessage(),
            ]);
        }

        // Money is integers; keep the session deterministic.
        $pdo->exec("SET TIME ZONE 'UTC'");
        $pdo->exec("SET statement_timeout = '10s'");

        self::$pdo = $pdo;
        return $pdo;
    }

    public static function reset(): void
    {
        self::$pdo = null;
    }

    /**
     * Run a callable inside a transaction, retrying on serialisation failures.
     *
     * @template T
     * @param callable(PDO):T $work
     * @return T
     */
    public static function transaction(callable $work, int $attempts = 3): mixed
    {
        $pdo = self::connection();

        for ($attempt = 1; ; $attempt++) {
            try {
                $pdo->beginTransaction();
                $result = $work($pdo);
                $pdo->commit();
                return $result;
            } catch (PDOException $exception) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                $retryable = $exception->getCode() === '40001' || $exception->getCode() === '40P01';
                if (!$retryable || $attempt >= $attempts) {
                    throw $exception;
                }
                usleep(20_000 * $attempt);
            } catch (\Throwable $throwable) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $throwable;
            }
        }
    }
}
