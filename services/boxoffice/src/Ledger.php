<?php

declare(strict_types=1);

namespace VirtualCinema\BoxOffice;

use PDO;

/**
 * The money layer.
 *
 * Nothing outside this class touches accounts.balance. Every movement is a
 * transaction with postings that sum to zero; the database enforces that with
 * a deferred constraint trigger, and enforces non-negative balances with a
 * table CHECK. Application code cannot create money by accident.
 */
final class Ledger
{
    /** Ensure a wallet exists for this user and return its account id. */
    public static function userAccount(PDO $pdo, string $userId, string $currency = 'USD'): string
    {
        $insert = $pdo->prepare(
            "INSERT INTO accounts (owner_type, owner_id, currency)
             VALUES ('user', :owner, :currency)
             ON CONFLICT DO NOTHING"
        );
        $insert->execute(['owner' => $userId, 'currency' => $currency]);

        $select = $pdo->prepare(
            "SELECT id FROM accounts WHERE owner_type = 'user' AND owner_id = :owner"
        );
        $select->execute(['owner' => $userId]);
        $id = $select->fetchColumn();

        if (!is_string($id) || $id === '') {
            throw new ServiceUnavailable('Could not open a wallet for this account.');
        }
        return $id;
    }

    public static function systemAccount(PDO $pdo, string $code): string
    {
        $select = $pdo->prepare(
            "SELECT id FROM accounts WHERE owner_type = 'system' AND code = :code"
        );
        $select->execute(['code' => $code]);
        $id = $select->fetchColumn();

        if (!is_string($id) || $id === '') {
            throw new ServiceUnavailable("System account '{$code}' is not provisioned.");
        }
        return $id;
    }

    public static function balance(PDO $pdo, string $accountId): int
    {
        $select = $pdo->prepare('SELECT balance FROM accounts WHERE id = :id');
        $select->execute(['id' => $accountId]);
        $value = $select->fetchColumn();
        return $value === false ? 0 : (int) $value;
    }

    /**
     * Write a balanced transaction.
     *
     * @param list<array{account: string, amount: int}> $postings positive = credit
     * @param array{idempotencyKey?: ?string, memo?: string, actorId?: ?string, orderId?: ?string} $options
     * @return array{id: string, replayed: bool}
     */
    public static function post(PDO $pdo, string $kind, array $postings, array $options = []): array
    {
        if ($postings === []) {
            throw new \InvalidArgumentException('A ledger transaction needs postings.');
        }

        $total = 0;
        foreach ($postings as $posting) {
            $total += (int) $posting['amount'];
        }
        if ($total !== 0) {
            // Fail before touching the database; the trigger is the backstop.
            throw new \LogicException("Ledger transaction for '{$kind}' does not balance (off by {$total}).");
        }

        $key = $options['idempotencyKey'] ?? null;

        $insertTx = $pdo->prepare(
            'INSERT INTO ledger_transactions (kind, memo, idempotency_key, order_id, actor_id)
             VALUES (:kind, :memo, :key, :order_id, :actor_id)
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING id'
        );
        $insertTx->execute([
            'kind' => $kind,
            'memo' => $options['memo'] ?? '',
            'key' => $key,
            'order_id' => $options['orderId'] ?? null,
            'actor_id' => $options['actorId'] ?? null,
        ]);

        $row = $insertTx->fetch();
        if ($row === false) {
            // Idempotent replay: the transaction already exists, postings applied.
            $existing = $pdo->prepare('SELECT id FROM ledger_transactions WHERE idempotency_key = :key');
            $existing->execute(['key' => $key]);
            $id = $existing->fetchColumn();
            if (!is_string($id)) {
                throw new ServiceUnavailable('Could not resolve a repeated ledger transaction.');
            }
            return ['id' => $id, 'replayed' => true];
        }

        $txId = (string) $row['id'];

        $insertPosting = $pdo->prepare(
            'INSERT INTO ledger_postings (tx_id, account_id, amount) VALUES (:tx, :account, :amount)'
        );
        foreach ($postings as $posting) {
            $insertPosting->execute([
                'tx' => $txId,
                'account' => $posting['account'],
                'amount' => (int) $posting['amount'],
            ]);
        }

        return ['id' => $txId, 'replayed' => false];
    }

    /** Convenience: debit one account, credit another. */
    public static function move(
        PDO $pdo,
        string $kind,
        string $fromAccount,
        string $toAccount,
        int $amount,
        array $options = []
    ): array {
        if ($amount <= 0) {
            throw new \InvalidArgumentException('Ledger movements must be positive.');
        }
        return self::post(
            $pdo,
            $kind,
            [
                ['account' => $fromAccount, 'amount' => -$amount],
                ['account' => $toAccount, 'amount' => $amount],
            ],
            $options
        );
    }

    /** Fee in minor units for a basis-points rate, rounded down in the house's favour. */
    public static function fee(int $amountCents, int $basisPoints): int
    {
        if ($basisPoints <= 0) {
            return 0;
        }
        return intdiv($amountCents * $basisPoints, 10_000);
    }
}
