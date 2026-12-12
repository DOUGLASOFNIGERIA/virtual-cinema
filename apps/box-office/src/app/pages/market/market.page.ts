import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { InventoryItem, MarketListing, MyListing } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { dateTime, dollarsToCents, money, titleCase } from '../../core/format';
import { InventoryService } from '../../core/inventory.service';
import { ToastService } from '../../core/toast.service';
import { WalletService } from '../../core/wallet.service';

@Component({
  selector: 'app-market-page',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './market.page.html',
  styleUrl: './market.page.css',
})
export class MarketPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly inventoryService = inject(InventoryService);
  private readonly wallet = inject(WalletService);
  private readonly toasts = inject(ToastService);
  private readonly route = inject(ActivatedRoute);

  readonly money = money;
  readonly dateTime = dateTime;
  readonly titleCase = titleCase;
  readonly signedIn = this.api.signedIn;

  readonly listings = signal<MarketListing[]>([]);
  readonly mine = signal<MyListing[]>([]);
  readonly loading = signal(true);
  readonly error = signal<UiError | null>(null);
  readonly busyId = signal<string | null>(null);

  readonly inventoryItemId = signal('');
  readonly priceDollars = signal('');
  readonly listingError = signal<UiError | null>(null);
  readonly listingBusy = signal(false);

  readonly resellableInventory = computed<InventoryItem[]>(() =>
    this.inventoryService
      .items()
      .filter((item) => item.status === 'held' && item.catalog?.isResellable),
  );

  readonly chosenItem = computed<InventoryItem | undefined>(() =>
    this.resellableInventory().find((item) => item.id === this.inventoryItemId()),
  );

  readonly priceCents = computed(() => dollarsToCents(this.priceDollars()));

  /** A sensible opening price: acquisition cost or the resale floor, whichever is higher. */
  readonly suggestedPrice = computed(() => {
    const item = this.chosenItem();
    if (!item) return null;
    const floor = item.catalog?.resaleFloorCents ?? 0;
    const paid = item.acquiredForCents ?? 0;
    return Math.max(floor, paid, 100);
  });

  async ngOnInit(): Promise<void> {
    const preset = this.route.snapshot.queryParamMap.get('inventoryItemId');
    if (preset) this.inventoryItemId.set(preset);
    await this.load();
    if (preset) this.suggestPrice();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const { items } = await this.api.client.market.listings(60);
      this.listings.set(items ?? []);
      if (this.api.signedIn()) {
        await this.inventoryService.refresh();
        const myListings = await this.api.client.market.mine();
        this.mine.set(myListings.items ?? []);
      }
    } catch (error) {
      this.error.set(asUiError(error));
    } finally {
      this.loading.set(false);
    }
  }

  suggestPrice(): void {
    const suggested = this.suggestedPrice();
    if (suggested && !this.priceDollars()) this.priceDollars.set((suggested / 100).toFixed(2));
  }

  onInventorySelect(event: Event): void {
    this.inventoryItemId.set((event.target as HTMLSelectElement).value);
    this.suggestPrice();
  }

  onPriceInput(event: Event): void {
    this.priceDollars.set((event.target as HTMLInputElement).value);
    this.listingError.set(null);
  }

  glyph(kind: string | null | undefined, glyph?: string | null): string {
    if (glyph) return glyph;
    switch (kind) {
      case 'popcorn': return '🍿';
      case 'drink': return '🥤';
      case 'flower': return '🌹';
      case 'ring': return '💍';
      default: return '✦';
    }
  }

  async createListing(): Promise<void> {
    if (this.listingBusy()) return;
    const inventoryItemId = this.inventoryItemId();
    const priceCents = this.priceCents();
    if (!inventoryItemId) {
      this.listingError.set({ code: 'PICK_ITEM', message: 'Pick an item from your collection.', status: 0 });
      return;
    }
    if (priceCents === null || priceCents < 100) {
      this.listingError.set({ code: 'PRICE_INVALID', message: 'Set a price of at least $1.00.', status: 0 });
      return;
    }

    this.listingBusy.set(true);
    this.listingError.set(null);
    try {
      await this.api.client.market.list({ inventoryItemId, priceCents });
      this.toasts.success('Listed for sale', `${money(priceCents)} asking price.`);
      this.inventoryItemId.set('');
      this.priceDollars.set('');
      await this.load();
    } catch (error) {
      const ui = asUiError(error);
      this.listingError.set(ui);
    } finally {
      this.listingBusy.set(false);
    }
  }

  async buy(listing: MarketListing): Promise<void> {
    if (this.busyId()) return;
    this.busyId.set(listing.id);
    try {
      await this.api.client.market.buy(listing.id);
      this.toasts.success(`${listing.catalog?.name ?? 'Item'} purchased`, 'Added to your collection.');
      await this.wallet.refresh();
      await this.load();
    } catch (error) {
      const ui = asUiError(error);
      this.toasts.error('Could not buy listing', ui.message, ui.code);
    } finally {
      this.busyId.set(null);
    }
  }

  async cancel(listingId: string): Promise<void> {
    if (this.busyId()) return;
    this.busyId.set(listingId);
    try {
      await this.api.client.market.cancel(listingId);
      this.toasts.info('Listing withdrawn', 'The item is back in your collection.');
      await this.inventoryService.refresh();
      await this.load();
    } catch (error) {
      const ui = asUiError(error);
      this.toasts.error('Could not cancel listing', ui.message, ui.code);
    } finally {
      this.busyId.set(null);
    }
  }
}
