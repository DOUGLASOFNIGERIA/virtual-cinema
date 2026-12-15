import { DecimalPipe } from '@angular/common';
import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import Hls from 'hls.js';
import type { Order, Ticket } from '@contracts/index';
import { ApiService, asUiError, type UiError } from '../../core/api.service';
import { dateTime, money, showtimeStamp } from '../../core/format';

/**
 * The screening itself: a ticket holder opens their film and it streams with
 * adaptive bitrate and a visible buffer so a weak connection degrades instead
 * of breaking.
 */
@Component({
  selector: 'app-watch-page',
  standalone: true,
  imports: [RouterLink, DecimalPipe],
  templateUrl: './watch.page.html',
  styleUrl: './watch.page.css',
})
export class WatchPage implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);

  readonly videoRef = viewChild<ElementRef<HTMLVideoElement>>('video');

  readonly orderId = this.route.snapshot.paramMap.get('orderId') ?? '';
  readonly ticketId = this.route.snapshot.paramMap.get('ticketId') ?? '';

  readonly order = signal<Order | null>(null);
  readonly ticket = signal<Ticket | null>(null);
  readonly loading = signal(true);
  readonly error = signal<UiError | null>(null);

  readonly waiting = signal(true);
  readonly reconnect = signal(false);
  readonly retryAttempt = signal(0);
  readonly bufferAhead = signal(0);
  readonly muted = signal(false);
  readonly levels = signal<Array<{ index: number; label: string }>>([]);
  readonly selectedLevel = signal(-1);
  readonly usingHouseReel = signal(false);

  /** Played when a title has no licensed stream attached (demo content). */
  static readonly HOUSE_REEL = 'https://archive.org/download/his_girl_friday/his_girl_friday_512kb.mp4';

  readonly money = money;
  readonly dateTime = dateTime;

  readonly stamp = computed(() => {
    const value = this.ticket()?.startsAt;
    return value ? showtimeStamp(value) : null;
  });
  readonly bufferTone = computed(() => {
    const seconds = this.bufferAhead();
    return seconds >= 12 ? 'good' : seconds >= 4 ? 'warn' : 'bad';
  });

  private hls: Hls | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastGood = 0;
  private readonly source = signal('');
  private attached = false;

  constructor() {
    // The <video> only exists after the ticket renders; attach once both the
    // element and the stream URL are available.
    effect(() => {
      const element = this.videoRef();
      const source = this.source();
      if (element && source && !this.attached) {
        this.attached = true;
        this.attach();
      }
    });
  }

  ngOnInit(): void {
    void this.load();
  }

  ngOnDestroy(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.hls?.destroy();
    this.hls = null;
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const { order } = await this.api.client.orders.get(this.orderId);
      this.order.set(order);
      const ticket = (order.tickets ?? []).find((candidate) => candidate.id === this.ticketId) ?? null;
      this.ticket.set(ticket);
      if (!ticket) {
        this.error.set({ code: 'TICKET_NOT_FOUND', message: 'That ticket is not part of this order.', status: 404 });
        return;
      }
      this.source.set(ticket.streamUrl || WatchPage.HOUSE_REEL);
      this.usingHouseReel.set(!ticket.streamUrl);
    } catch (cause) {
      this.error.set(asUiError(cause));
    } finally {
      this.loading.set(false);
    }
  }

  private attach(keepPosition = false): void {
    const element = this.videoRef()?.nativeElement;
    const source = this.source();
    if (!element || !source) return;
    if (!keepPosition) this.lastGood = 0;
    this.hls?.destroy();
    this.hls = null;
    this.levels.set([]);
    this.selectedLevel.set(-1);
    this.waiting.set(true);
    this.reconnect.set(false);

    const isHls = /\.m3u8($|\?)/i.test(source);
    if (isHls && Hls.isSupported()) {
      const instance = new Hls({
        abrEwmaDefaultEstimate: 500_000,
        startLevel: -1,
        capLevelToPlayerSize: true,
        maxBufferLength: 30,
        maxMaxBufferLength: 120,
        backBufferLength: 30,
        manifestLoadingMaxRetry: 6,
        levelLoadingMaxRetry: 6,
        fragLoadingMaxRetry: 8,
      });
      this.hls = instance;
      instance.loadSource(source);
      instance.attachMedia(element);
      instance.on(Hls.Events.MANIFEST_PARSED, () => {
        this.levels.set(
          instance.levels.map((level, index) => ({
            index,
            label: level.height ? `${level.height}p` : `${Math.round(level.bitrate / 1000)} kbps`,
          })),
        );
        if (keepPosition && this.lastGood > 1) element.currentTime = this.lastGood;
        void this.play();
      });
      instance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        this.reconnect.set(true);
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) instance.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) instance.recoverMediaError();
        this.scheduleRetry();
      });
    } else {
      element.src = source;
      element.load();
      if (keepPosition && this.lastGood > 1) element.currentTime = this.lastGood;
      void this.play();
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const attempt = this.retryAttempt() + 1;
    this.retryAttempt.set(attempt);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.attach(true);
    }, Math.min(15_000, 800 * 2 ** (attempt - 1)));
  }

  async play(): Promise<void> {
    const element = this.videoRef()?.nativeElement;
    if (!element) return;
    try {
      await element.play();
    } catch {
      element.muted = true;
      this.muted.set(true);
      await element.play().catch(() => undefined);
    }
  }

  pause(): void {
    this.videoRef()?.nativeElement.pause();
  }

  unmute(): void {
    const element = this.videoRef()?.nativeElement;
    if (!element) return;
    element.muted = false;
    this.muted.set(false);
    void this.play();
  }

  onLevelChange(event: Event): void {
    const value = Number((event.target as HTMLSelectElement).value);
    this.selectedLevel.set(value);
    if (this.hls) this.hls.currentLevel = value;
  }

  onTimeUpdate(): void {
    const element = this.videoRef()?.nativeElement;
    if (!element) return;
    if (element.currentTime > 0) this.lastGood = element.currentTime;
    const ranges = element.buffered;
    let ahead = 0;
    for (let index = 0; index < ranges.length; index += 1) {
      if (ranges.start(index) <= element.currentTime + 0.5 && ranges.end(index) > element.currentTime) {
        ahead = Math.max(ahead, ranges.end(index) - element.currentTime);
      }
    }
    this.bufferAhead.set(ahead);
  }

  onWaiting(): void {
    this.waiting.set(true);
  }

  onPlaying(): void {
    this.waiting.set(false);
    this.reconnect.set(false);
    this.retryAttempt.set(0);
  }
}
