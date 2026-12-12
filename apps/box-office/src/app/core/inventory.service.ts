import { Injectable, inject, signal } from '@angular/core';
import type { InventoryItem } from '@contracts/index';
import { ApiService, asUiError, type UiError } from './api.service';

/** The collection in the cupboard: one place to read owned concessions. */
@Injectable({ providedIn: 'root' })
export class InventoryService {
  private readonly api = inject(ApiService);

  readonly items = signal<InventoryItem[]>([]);
  readonly loading = signal(false);
  readonly error = signal<UiError | null>(null);
  readonly loaded = signal(false);

  readonly held = signal<InventoryItem[]>([]);

  async refresh(): Promise<InventoryItem[]> {
    if (!this.api.signedIn()) {
      this.items.set([]);
      this.loaded.set(false);
      return [];
    }
    this.loading.set(true);
    this.error.set(null);
    try {
      const { items } = await this.api.client.shop.inventory();
      this.items.set(items);
      this.held.set(items.filter((item) => item.status === 'held'));
      this.loaded.set(true);
      return items;
    } catch (error) {
      this.error.set(asUiError(error));
      return [];
    } finally {
      this.loading.set(false);
    }
  }

  ownedCount(sku: string): number {
    return this.held().filter((item) => item.catalog?.sku === sku).length;
  }

  /** Newest item for a SKU that can still be listed or gifted. */
  newestHeld(sku: string): InventoryItem | undefined {
    return this.held().find((item) => item.catalog?.sku === sku);
  }

  reset(): void {
    this.items.set([]);
    this.held.set([]);
    this.loaded.set(false);
    this.error.set(null);
  }
}
