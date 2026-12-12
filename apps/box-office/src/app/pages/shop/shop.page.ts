import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { InventoryItem, ShopCard } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { money, titleCase } from '../../core/format';
import { InventoryService } from '../../core/inventory.service';
import { ToastService } from '../../core/toast.service';
import { WalletService } from '../../core/wallet.service';

type ShopFilter = 'all' | 'popcorn' | 'drink' | 'flower' | 'ring' | 'golden' | 'resellable';

@Component({
  selector: 'app-shop-page',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './shop.page.html',
  styleUrl: './shop.page.css',
})
export class ShopPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly inventoryService = inject(InventoryService);
  private readonly wallet = inject(WalletService);
  private readonly toasts = inject(ToastService);

  readonly money = money;
  readonly titleCase = titleCase;
  readonly signedIn = this.api.signedIn;

  readonly items = signal<ShopCard[]>([]);
  readonly loading = signal(true);
  readonly error = signal<UiError | null>(null);
  readonly busySku = signal<string | null>(null);
  readonly quantity = signal(1);
  readonly filter = signal<ShopFilter>('all');

  readonly inventory = computed<InventoryItem[]>(() => this.inventoryService.items().filter((i) => i.status === 'held'));
  readonly resellable = computed<InventoryItem[]>(() => this.inventory().filter((i) => i.catalog?.isResellable));

  readonly filters: Array<{ value: ShopFilter; label: string }> = [
    { value: 'all', label: 'Everything' },
    { value: 'popcorn', label: 'Golden popcorn' },
    { value: 'drink', label: 'Drinks' },
    { value: 'flower', label: 'Flowers' },
    { value: 'ring', label: 'Rings' },
    { value: 'golden', label: 'Golden' },
    { value: 'resellable', label: 'Resellable' },
  ];

  readonly filtered = computed<ShopCard[]>(() => {
    const filter = this.filter();
    const items = this.items();
    if (filter === 'all') return items;
    if (filter === 'golden') return items.filter((item) => item.isGolden);
    if (filter === 'resellable') return items.filter((item) => item.isResellable);
    return items.filter((item) => item.kind === filter);
  });

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const { items } = await this.api.client.shop.catalog();
      this.items.set(items ?? []);
      if (this.api.signedIn()) await this.inventoryService.refresh();
    } catch (error) {
      this.error.set(asUiError(error));
    } finally {
      this.loading.set(false);
    }
  }

  glyph(item: ShopCard): string {
    if (item.glyph) return item.glyph;
    switch (item.kind) {
      case 'popcorn': return '🍿';
      case 'drink': return '🥤';
      case 'flower': return '🌹';
      case 'ring': return '💍';
      default: return '✦';
    }
  }

  async buy(item: ShopCard): Promise<void> {
    if (this.busySku()) return;
    if (!this.api.signedIn()) return;
    const quantity = Math.max(1, Math.min(20, Math.floor(this.quantity() || 1)));
    this.busySku.set(item.sku);
    try {
      const result = await this.api.client.shop.buy({ sku: item.sku, quantity });
      this.wallet.adopt(result.wallet);
      await this.inventoryService.refresh();
      this.toasts.success(`${item.name} purchased`, `${money(item.priceCents * quantity)} from your wallet.`);
    } catch (error) {
      const ui = asUiError(error);
      this.toasts.error(`Could not buy ${item.name}`, ui.message, ui.code);
    } finally {
      this.busySku.set(null);
    }
  }

  onQuantity(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.quantity.set(Number.isFinite(value) ? Math.max(1, Math.min(20, Math.floor(value))) : 1);
  }
}
