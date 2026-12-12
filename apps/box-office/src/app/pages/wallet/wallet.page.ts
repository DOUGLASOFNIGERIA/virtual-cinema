import { Component, DestroyRef, OnInit, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Transaction } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { dateTime, dollarsToCents, money, newIdempotencyKey, prefersReducedMotion, signedMoney, titleCase } from '../../core/format';
import { ToastService } from '../../core/toast.service';
import { WalletService } from '../../core/wallet.service';

const PRESETS = [2000, 5000, 10000];
const MIN_TOPUP = 100;
const MAX_TOPUP = 50_000;

@Component({
  selector: 'app-wallet-page',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './wallet.page.html',
  styleUrl: './wallet.page.css',
})
export class WalletPage implements OnInit {
  private readonly api = inject(ApiService);
  readonly wallet = inject(WalletService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly presets = PRESETS;
  readonly transactions = signal<Transaction[]>([]);
  readonly loading = signal(true);
  readonly ledgerLoading = signal(false);
  readonly error = signal<UiError | null>(null);
  readonly ledgerError = signal<UiError | null>(null);
  readonly toppingUp = signal(false);
  readonly topupError = signal<UiError | null>(null);
  readonly customAmount = signal('');
  readonly coinSpin = signal(false);

  readonly money = money;
  readonly signedMoney = signedMoney;
  readonly dateTime = dateTime;

  /** Animated balance: counts up (or down) whenever the ledger moves. */
  readonly displayedBalance = signal(0);
  private target = 0;
  private frame = 0;
  private spinTimer?: ReturnType<typeof setTimeout>;
  private topupKey: { key: string; amount: number } | null = null;

  readonly totals = computed(() => {
    const rows = this.transactions();
    return {
      in: rows.filter((row) => row.amountCents > 0).reduce((sum, row) => sum + row.amountCents, 0),
      out: rows.filter((row) => row.amountCents < 0).reduce((sum, row) => sum + Math.abs(row.amountCents), 0),
      count: rows.length,
    };
  });

  readonly customCents = computed(() => dollarsToCents(this.customAmount()));

  constructor() {
    effect(() => {
      const balance = this.wallet.balanceCents();
      if (balance !== this.target) {
        this.target = balance;
        this.animateTo(balance);
      }
    });
    this.destroyRef.onDestroy(() => {
      if (this.frame) cancelAnimationFrame(this.frame);
      if (this.spinTimer) clearTimeout(this.spinTimer);
    });
  }

  ngOnInit(): void {
    void this.reload();
  }

  async reload(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    const wallet = await this.wallet.refresh();
    if (!wallet && this.wallet.error()) {
      this.error.set(this.wallet.error());
    }
    this.animateTo(wallet?.balanceCents ?? 0);
    this.loading.set(false);
    await this.loadLedger();
  }

  async loadLedger(): Promise<void> {
    this.ledgerLoading.set(true);
    this.ledgerError.set(null);
    try {
      const { items } = await this.api.client.wallet.transactions(40);
      this.transactions.set(items ?? []);
    } catch (error) {
      this.ledgerError.set(asUiError(error));
    } finally {
      this.ledgerLoading.set(false);
    }
  }

  async addFunds(amountCents: number): Promise<void> {
    if (this.toppingUp()) return;
    if (amountCents < MIN_TOPUP || amountCents > MAX_TOPUP) {
      this.topupError.set({
        code: 'AMOUNT_OUT_OF_RANGE',
        message: `Top-ups run from ${money(MIN_TOPUP)} to ${money(MAX_TOPUP)}.`,
        status: 0,
      });
      return;
    }

    // Reuse the key only while retrying the exact same top-up.
    const key =
      this.topupKey && this.topupKey.amount === amountCents
        ? this.topupKey.key
        : newIdempotencyKey('topup');
    this.topupKey = { key, amount: amountCents };

    this.toppingUp.set(true);
    this.topupError.set(null);
    try {
      const wallet = await this.wallet.topUp(amountCents, key);
      this.topupKey = null;
      this.customAmount.set('');
      this.animateTo(wallet.balanceCents);
      this.fireCoin();
      this.toasts.success(`${money(amountCents)} added to your wallet.`, 'The ledger is up to date.');
      await this.loadLedger();
    } catch (error) {
      this.topupError.set(asUiError(error));
    } finally {
      this.toppingUp.set(false);
    }
  }

  onSubmitCustom(): void {
    const cents = this.customCents();
    if (cents === null) {
      this.topupError.set({ code: 'AMOUNT_INVALID', message: 'Enter an amount in dollars, like 35 or 12.50.', status: 0 });
      return;
    }
    void this.addFunds(cents);
  }

  onCustomInput(event: Event): void {
    this.customAmount.set((event.target as HTMLInputElement).value);
    this.topupError.set(null);
  }

  coinCount(): number {
    return Math.floor(this.wallet.balanceCents() / 2000) + 1;
  }

  kindGlyph(kind: string): string {
    switch (kind) {
      case 'topup':
        return '✦';
      case 'ticket_purchase':
        return '🎟';
      case 'shop_purchase':
        return '🍿';
      case 'market_purchase':
        return '⇄';
      case 'gift_purchase':
        return '🎁';
      default:
        return '·';
    }
  }

  kindLabel(kind: string): string {
    return titleCase(kind.replace(/_purchase$/, ''));
  }

  private fireCoin(): void {
    if (prefersReducedMotion()) return;
    this.coinSpin.set(false);
    setTimeout(() => this.coinSpin.set(true), 0);
    if (this.spinTimer) clearTimeout(this.spinTimer);
    this.spinTimer = setTimeout(() => this.coinSpin.set(false), 1400);
  }

  private animateTo(target: number): void {
    if (prefersReducedMotion()) {
      this.displayedBalance.set(target);
      return;
    }
    const from = this.displayedBalance();
    if (from === target) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    const start = performance.now();
    const duration = 850;
    const step = (now: number): void => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      this.displayedBalance.set(Math.round(from + (target - from) * eased));
      if (progress < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
}
