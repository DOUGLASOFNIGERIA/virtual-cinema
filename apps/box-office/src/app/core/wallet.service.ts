import { Injectable, computed, inject, signal } from '@angular/core';
import type { Wallet } from '@contracts/index';
import { ApiService, asUiError, type UiError } from './api.service';

/**
 * Shared wallet state so the nav, the seat picker and the till agree on one
 * balance. Every mutation goes through here and broadcasts the new wallet.
 */
@Injectable({ providedIn: 'root' })
export class WalletService {
  private readonly api = inject(ApiService);

  readonly wallet = signal<Wallet | null>(null);
  readonly loading = signal(false);
  readonly error = signal<UiError | null>(null);
  readonly balanceCents = computed(() => this.wallet()?.balanceCents ?? 0);
  readonly hasWallet = computed(() => this.wallet() !== null);

  async refresh(): Promise<Wallet | null> {
    if (!this.api.signedIn()) {
      this.wallet.set(null);
      return null;
    }
    this.loading.set(true);
    this.error.set(null);
    try {
      const { wallet } = await this.api.client.wallet.get();
      this.wallet.set(wallet);
      return wallet;
    } catch (error) {
      this.error.set(asUiError(error));
      return null;
    } finally {
      this.loading.set(false);
    }
  }

  async topUp(amountCents: number, key: string): Promise<Wallet> {
    const { wallet } = await this.api.client.wallet.topup(amountCents, key);
    this.wallet.set(wallet);
    return wallet;
  }

  /** Adopt a wallet returned by another mutation (shop, market, tickets). */
  adopt(wallet: Wallet | null | undefined): void {
    if (wallet) this.wallet.set(wallet);
  }

  reset(): void {
    this.wallet.set(null);
    this.error.set(null);
  }
}
