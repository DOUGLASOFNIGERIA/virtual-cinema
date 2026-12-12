import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { Order } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { dateTime, money, showtimeStamp, titleCase, type ShowtimeStamp } from '../../core/format';

@Component({
  selector: 'app-order-detail-page',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './order-detail.page.html',
  styleUrl: './order-detail.page.css',
})
export class OrderDetailPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);

  readonly money = money;
  readonly dateTime = dateTime;
  readonly titleCase = titleCase;

  readonly order = signal<Order | null>(null);
  readonly loading = signal(true);
  readonly error = signal<UiError | null>(null);

  readonly orderId = this.route.snapshot.paramMap.get('id') ?? '';

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const { order } = await this.api.client.orders.get(this.orderId);
      this.order.set(order);
    } catch (error) {
      this.error.set(asUiError(error));
    } finally {
      this.loading.set(false);
    }
  }

  stamp(value: string | null | undefined): ShowtimeStamp {
    return showtimeStamp(value);
  }
}
