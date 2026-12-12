import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Order } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { dateTime, money, titleCase } from '../../core/format';

@Component({
  selector: 'app-orders-page',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './orders.page.html',
  styleUrl: './orders.page.css',
})
export class OrdersPage implements OnInit {
  private readonly api = inject(ApiService);

  readonly money = money;
  readonly dateTime = dateTime;
  readonly titleCase = titleCase;

  readonly orders = signal<Order[]>([]);
  readonly loading = signal(true);
  readonly error = signal<UiError | null>(null);

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const { items } = await this.api.client.orders.list(50);
      this.orders.set(items ?? []);
    } catch (error) {
      this.error.set(asUiError(error));
    } finally {
      this.loading.set(false);
    }
  }

  kindGlyph(kind: string): string {
    switch (kind) {
      case 'ticket': return '🎟️';
      case 'shop': return '🍿';
      case 'market': return '✦';
      case 'gift': return '🌹';
      default: return '•';
    }
  }
}
