import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiError } from '@contracts/index';
import type { Order, Seat, ShowtimeDetail } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { dateTime, money, newIdempotencyKey, showtimeStamp, type ShowtimeStamp } from '../../core/format';
import { ToastService } from '../../core/toast.service';
import { WalletService } from '../../core/wallet.service';
import { PosterComponent } from '../../shared/poster.component';

const MAX_SEATS = 10;
const MIN_TOPUP = 100;
const MAX_TOPUP = 50_000;

type SeatMark = 'selected' | 'blocked' | 'free';

@Component({
  selector: 'app-showtime-page',
  standalone: true,
  imports: [RouterLink, PosterComponent],
  templateUrl: './showtime.page.html',
  styleUrl: './showtime.page.css',
})
export class ShowtimePage implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly wallet = inject(WalletService);
  private readonly toasts = inject(ToastService);

  readonly showtimeId = this.route.snapshot.paramMap.get('id') ?? '';
  readonly detail = signal<ShowtimeDetail | null>(null);
  readonly loading = signal(true);
  readonly refreshing = signal(false);
  readonly notFound = signal(false);
  readonly error = signal<UiError | null>(null);
  readonly selected = signal<string[]>([]);
  readonly buying = signal(false);
  readonly purchaseError = signal<UiError | null>(null);
  readonly requiredCents = signal<number | null>(null);
  readonly toppingUp = signal(false);
  readonly reveal = signal<Order | null>(null);
  readonly limitNotice = signal<string | null>(null);
  readonly now = signal(Date.now());

  readonly maxSeats = MAX_SEATS;
  readonly money = money;
  readonly dateTime = dateTime;

  private ticker?: ReturnType<typeof setInterval>;
  private purchaseIntent: { key: string; signature: string } | null = null;

  readonly stamp = computed<ShowtimeStamp | null>(() => {
    const detail = this.detail();
    return detail ? showtimeStamp(detail.startsAt) : null;
  });

  readonly seats = computed<Seat[]>(() =>
    (this.detail()?.seatMap ?? []).flatMap((row) => row.seats),
  );

  readonly selectedSeats = computed<Seat[]>(() => {
    const keys = new Set(this.selected());
    return this.seats().filter((seat) => keys.has(seatKey(seat)));
  });

  readonly totalCents = computed(() => {
    const price = this.detail()?.priceCents ?? 0;
    return price * this.selected().length;
  });

  readonly balance = computed(() => this.wallet.balanceCents());
  readonly shortfall = computed(() => Math.max(0, this.totalCents() - this.balance()));
  readonly canAfford = computed(() => !this.api.signedIn() || this.balance() >= this.totalCents());

  readonly topUpAmount = computed(() => {
    const required = this.requiredCents();
    const shortfall = required !== null ? required - this.balance() : this.shortfall();
    const needed = Math.max(MIN_TOPUP, shortfall);
    const rounded = Math.ceil(needed / 100) * 100;
    return Math.min(MAX_TOPUP, rounded);
  });

  readonly seatsRemaining = computed(() => {
    const detail = this.detail();
    if (!detail) return 0;
    return Math.max(0, detail.seatsRemaining - this.selected().length);
  });

  readonly saleClosed = computed(() => {
    const detail = this.detail();
    if (!detail) return false;
    return detail.status === 'cancelled' || detail.status === 'ended';
  });

  ngOnInit(): void {
    void this.load();
    if (this.api.signedIn()) void this.wallet.refresh();
    this.ticker = setInterval(() => this.now.set(Date.now()), 30_000);
  }

  ngOnDestroy(): void {
    if (this.ticker) clearInterval(this.ticker);
  }

  private async load(first = true): Promise<void> {
    if (first) this.loading.set(true);
    else this.refreshing.set(true);
    this.error.set(null);
    this.notFound.set(false);
    try {
      const { showtime } = await this.api.client.showtimes.get(this.showtimeId);
      this.detail.set(showtime);
      this.pruneSelection();
    } catch (error) {
      const ui = asUiError(error);
      if (ui.status === 404) this.notFound.set(true);
      else this.error.set(ui);
    } finally {
      this.loading.set(false);
      this.refreshing.set(false);
    }
  }

  /** Drop any selected seat that has since been taken or closed. */
  private pruneSelection(): void {
    const taken = new Set(this.seats().filter((seat) => seat.blocked).map(seatKey));
    const next = this.selected().filter((key) => !taken.has(key));
    if (next.length !== this.selected().length) this.selected.set(next);
  }

  seatFor(row: number, col: number): Seat | undefined {
    return this.seats().find((seat) => seat.row === row && seat.col === col);
  }

  markOf(seat: Seat): SeatMark {
    if (seat.blocked) return 'blocked';
    return this.selected().includes(seatKey(seat)) ? 'selected' : 'free';
  }

  toggleSeat(seat: Seat): void {
    if (seat.blocked || this.buying() || this.saleClosed()) return;
    const key = seatKey(seat);
    const current = this.selected();
    if (current.includes(key)) {
      this.selected.set(current.filter((value) => value !== key));
      this.limitNotice.set(null);
      this.purchaseError.set(null);
      this.requiredCents.set(null);
      return;
    }
    if (current.length >= MAX_SEATS) {
      this.limitNotice.set(`One order holds at most ${MAX_SEATS} seats.`);
      return;
    }
    this.limitNotice.set(null);
    this.purchaseError.set(null);
    this.requiredCents.set(null);
    this.selected.set([...current, key]);
  }

  clearSelection(): void {
    this.selected.set([]);
    this.purchaseError.set(null);
    this.requiredCents.set(null);
    this.limitNotice.set(null);
  }

  private signature(): string {
    return `${this.showtimeId}|${[...this.selected()].sort().join(',')}`;
  }

  private keyForAttempt(): string {
    const signature = this.signature();
    if (this.purchaseIntent && this.purchaseIntent.signature === signature) {
      return this.purchaseIntent.key;
    }
    const key = newIdempotencyKey('seats');
    this.purchaseIntent = { key, signature };
    return key;
  }

  async buy(): Promise<void> {
    const detail = this.detail();
    if (!detail || this.buying() || this.selected().length === 0) return;
    if (!this.api.signedIn()) return;

    this.buying.set(true);
    this.purchaseError.set(null);
    this.requiredCents.set(null);
    const key = this.keyForAttempt();
    const payload = this.selectedSeats().map((seat) => ({ row: seat.row, col: seat.col }));

    try {
      const { order, replayed } = await this.api.client.orders.buyTickets(
        { showtimeId: this.showtimeId, seats: payload },
        key,
      );
      this.purchaseIntent = null;
      this.selected.set([]);
      this.reveal.set(order);
      this.toasts.success(
        replayed ? 'That order was already in the ledger.' : 'Seats are yours.',
        `${order.tickets?.length ?? payload.length} ticket(s) · ${money(order.totalCents)}`,
      );
      await Promise.all([this.wallet.refresh(), this.load(false)]);
    } catch (error) {
      this.handlePurchaseError(error);
    } finally {
      this.buying.set(false);
    }
  }

  private handlePurchaseError(error: unknown): void {
    if (error instanceof ApiError) {
      if (error.code === 'SEAT_TAKEN') {
        this.purchaseError.set(asUiError(error));
        this.toasts.error('A seat was taken first.', 'The map has been refreshed — choose again.', error.code);
        void this.load(false);
        return;
      }
      if (error.code === 'INSUFFICIENT_FUNDS') {
        const required = Number(error.details?.['requiredCents'] ?? 0);
        this.requiredCents.set(Number.isFinite(required) && required > 0 ? required : this.totalCents());
        this.purchaseError.set(asUiError(error));
        return;
      }
      if (error.code === 'SHOWTIME_CLOSED') {
        this.purchaseError.set(asUiError(error));
        void this.load(false);
        return;
      }
    }
    const ui = asUiError(error);
    this.purchaseError.set(ui);
    this.toasts.error('The purchase did not go through.', ui.message, ui.code);
  }

  async topUpAndRetry(): Promise<void> {
    if (this.toppingUp() || this.buying()) return;
    const amount = this.topUpAmount();
    this.toppingUp.set(true);
    try {
      await this.wallet.topUp(amount, newIdempotencyKey('topup'));
      this.toasts.success(`${money(amount)} added.`, 'Trying your seats again…');
      this.requiredCents.set(null);
      this.purchaseError.set(null);
      await this.buy();
    } catch (error) {
      const ui = asUiError(error);
      this.purchaseError.set(ui);
      this.toasts.error('Top-up failed.', ui.message, ui.code);
    } finally {
      this.toppingUp.set(false);
    }
  }

  dismissReveal(): void {
    this.reveal.set(null);
  }

  seatLabel(seat: Seat): string {
    return seat.label;
  }

  rowGap(row: { seats: Seat[] }, index: number): string {
    return row.seats[index]?.aisleAfter ? '0.9rem' : '0.25rem';
  }

  get requiresLogin(): boolean {
    return !this.api.signedIn();
  }
}

function seatKey(seat: Seat): string {
  return `${seat.row}:${seat.col}`;
}
