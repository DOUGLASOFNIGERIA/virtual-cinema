<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice\Controllers;

use PDO;
use VirtualCinema\BoxOffice\Auth;
use VirtualCinema\BoxOffice\Db;
use VirtualCinema\BoxOffice\Ledger;
use VirtualCinema\BoxOffice\PaymentRequired;
use VirtualCinema\BoxOffice\Request;
use VirtualCinema\BoxOffice\Response;
use VirtualCinema\BoxOffice\ValidationError;

/**
 * The user's wallet: balance, movement history, and top-ups.
 *
 * A top-up is money entering the system from outside, so it is the one place
 * where the treasury account goes negative by design — that is the mirror of
 * real currency entering circulation. Everything else moves money between
 * accounts that already hold it.
 */
final class WalletController
{
    private const MAX_TOPUP_CENTS = 50_000; // $500.00
    private const MIN_TOPUP_CENTS = 100;    // $1.00

    public static function show(Request $request): never
    {
        $userId = Auth::userId($request);
        $pdo = Db::connection();

        $wallet = Ledger::userAccount($pdo, $userId);

        Response::ok([
            'wallet' => [
                'accountId' => $wallet,
                'balanceCents' => Ledger::balance($pdo, $wallet),
                'currency' => 'USD',
            ],
        ]);
    }

    public static function topup(Request $request): never
    {
        $userId = Auth::userId($request);
        $amount = $request->intInput('amountCents', self::MIN_TOPUP_CENTS, self::MAX_TOPUP_CENTS);
        $key = $request->idempotencyKey();

        Db::transaction(static function (PDO $pdo) use ($userId, $amount, $key): void {
            $wallet = Ledger::userAccount($pdo, $userId);
            $treasury = Ledger::systemAccount($pdo, 'treasury');

            Ledger::post(
                $pdo,
                'topup',
                [
                    ['account' => $treasury, 'amount' => -$amount],
                    ['account' => $wallet, 'amount' => $amount],
                ],
                [
                    'idempotencyKey' => $key !== null ? 'ledger:topup:' . $key : null,
                    'memo' => 'Wallet top-up',
                    'actorId' => $userId,
                ]
            );
        });

        $pdo = Db::connection();
        $wallet = Ledger::userAccount($pdo, $userId);
        Response::created([
            'wallet' => [
                'accountId' => $wallet,
                'balanceCents' => Ledger::balance($pdo, $wallet),
                'currency' => 'USD',
            ],
        ]);
    }

    public static function transactions(Request $request): never
    {
        $userId = Auth::userId($request);
        $pdo = Db::connection();
        $wallet = Ledger::userAccount($pdo, $userId);
        $limit = $request->queryInt('limit', 30, 1, 100);

        $statement = $pdo->prepare(
            'SELECT t.id, t.kind, t.memo, t.created_at, p.amount,
                    coalesce(after_balance.balance, 0) AS running_balance
               FROM ledger_postings p
               JOIN ledger_transactions t ON t.id = p.tx_id
               LEFT JOIN LATERAL (
                    SELECT sum(p2.amount) AS balance
                      FROM ledger_postings p2
                     WHERE p2.account_id = p.account_id AND p2.id <= p.id
               ) AS after_balance ON TRUE
              WHERE p.account_id = :account
              ORDER BY p.id DESC
              LIMIT :limit'
        );
        $statement->bindValue(':account', $wallet);
        $statement->bindValue(':limit', $limit, PDO::PARAM_INT);
        $statement->execute();

        Response::ok([
            'items' => array_map(static fn (array $row): array => [
                'txId' => $row['id'],
                'kind' => $row['kind'],
                'memo' => $row['memo'],
                'amountCents' => (int) $row['amount'],
                'balanceAfterCents' => (int) $row['running_balance'],
                'createdAt' => $row['created_at'],
            ], $statement->fetchAll()),
        ]);
    }
}
