import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { MovieCard, MovieRef, Showtime } from '@contracts/index';
import { ApiService, asUiError } from '../../core/api.service';
import { durationLabel, genreLabel, money, showtimeStamp, type ShowtimeStamp } from '../../core/format';
import { PosterComponent } from '../../shared/poster.component';

interface ScreeningTime {
  showtime: Showtime;
  stamp: ShowtimeStamp;
  tight: boolean;
  soldOut: boolean;
}

interface ScreeningGroup {
  movie: MovieRef;
  card: MovieCard | null;
  times: ScreeningTime[];
}

@Component({
  selector: 'app-home-page',
  standalone: true,
  imports: [RouterLink, PosterComponent],
  templateUrl: './home.page.html',
  styleUrl: './home.page.css',
})
export class HomePage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly movies = signal<MovieCard[]>([]);
  readonly showtimes = signal<Showtime[]>([]);
  readonly genres = signal<string[]>([]);
  readonly hero = signal<MovieCard | null>(null);
  readonly loading = signal(true);
  readonly refreshing = signal(false);
  readonly error = signal<string | null>(null);
  readonly code = signal<string | null>(null);
  readonly query = signal('');
  readonly genre = signal('');

  readonly money = money;
  readonly durationLabel = durationLabel;
  readonly genreLabel = genreLabel;

  private debounce?: ReturnType<typeof setTimeout>;
  private sequence = 0;

  readonly screenings = computed<ScreeningGroup[]>(() => {
    const cards = new Map(this.movies().map((movie) => [movie.id, movie]));
    const groups = new Map<string, ScreeningGroup>();

    for (const showtime of this.showtimes()) {
      if (!showtime.movie?.id) continue;
      if (cards.size && !cards.has(showtime.movie.id)) continue;

      let group = groups.get(showtime.movie.id);
      if (!group) {
        group = { movie: showtime.movie, card: cards.get(showtime.movie.id) ?? null, times: [] };
        groups.set(showtime.movie.id, group);
      }
      const stamp = showtimeStamp(showtime.startsAt);
      group.times.push({
        showtime,
        stamp,
        tight: showtime.seatsRemaining > 0 && showtime.seatsRemaining <= 12,
        soldOut: showtime.seatsRemaining <= 0,
      });
    }

    return [...groups.values()]
      .map((group) => ({
        ...group,
        times: group.times.sort(
          (a, b) => (a.stamp.iso || a.stamp.raw).localeCompare(b.stamp.iso || b.stamp.raw),
        ),
      }))
      .sort((a, b) => {
        const aStart = a.times[0]?.stamp.iso ?? '';
        const bStart = b.times[0]?.stamp.iso ?? '';
        return aStart.localeCompare(bStart);
      });
  });

  readonly totals = computed(() => {
    const groups = this.screenings();
    const seats = groups.reduce(
      (sum, group) => sum + group.times.reduce((s, time) => s + time.showtime.seatsRemaining, 0),
      0,
    );
    const prices = groups.flatMap((group) => group.times.map((time) => time.showtime.priceCents));
    return {
      films: groups.length,
      screenings: groups.reduce((sum, group) => sum + group.times.length, 0),
      seats,
      fromPrice: prices.length ? Math.min(...prices) : null,
    };
  });

  readonly heroFacts = computed(() => {
    const hero = this.hero();
    if (!hero) return null;
    const times = this.showtimes()
      .filter((showtime) => showtime.movie?.id === hero.id)
      .sort((a, b) => showtimeStamp(a.startsAt).iso.localeCompare(showtimeStamp(b.startsAt).iso));
    const next = times[0];
    return {
      count: times.length,
      fromPrice: times.length ? Math.min(...times.map((time) => time.priceCents)) : null,
      next: next ? showtimeStamp(next.startsAt) : null,
      nextId: next?.id ?? null,
    };
  });

  ngOnInit(): void {
    void this.load(true);
    this.destroyRef.onDestroy(() => {
      if (this.debounce) clearTimeout(this.debounce);
    });
  }

  private async load(first = false): Promise<void> {
    const sequence = ++this.sequence;
    if (first) this.loading.set(true);
    else this.refreshing.set(true);
    this.error.set(null);
    this.code.set(null);

    try {
      const needsSchedule = this.showtimes().length === 0;
      const [page, schedule] = await Promise.all([
        this.api.client.movies.list({
          query: this.query(),
          genre: this.genre(),
          sort: this.query() ? 'relevance' : 'featured',
          limit: 48,
        }),
        needsSchedule ? this.api.client.showtimes.list({ limit: 100 }) : Promise.resolve(null),
      ]);
      if (sequence !== this.sequence) return;

      const items = page.items ?? [];
      this.movies.set(items);
      if (schedule) this.showtimes.set(schedule.items ?? []);

      if (first) {
        this.genres.set([...new Set(items.flatMap((movie) => movie.genres ?? []))].sort());
      }
      if (!this.hero() && items.length) {
        this.hero.set(items.find((movie) => movie.isFeatured) ?? items[0]);
      }
    } catch (error) {
      if (sequence !== this.sequence) return;
      const ui = asUiError(error);
      this.error.set(ui.message);
      this.code.set(ui.code);
    } finally {
      if (sequence === this.sequence) {
        this.loading.set(false);
        this.refreshing.set(false);
      }
    }
  }

  onSearch(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.query.set(value);
    this.refreshing.set(true);
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.load(false), 320);
  }

  clearSearch(): void {
    if (!this.query()) return;
    this.query.set('');
    if (this.debounce) clearTimeout(this.debounce);
    void this.load(false);
  }

  toggleGenre(slug: string): void {
    this.genre.set(this.genre() === slug ? '' : slug);
    void this.load(false);
  }

  retry(): void {
    void this.load(this.movies().length === 0);
  }

  clearAll(): void {
    this.query.set('');
    this.genre.set('');
    void this.load(false);
  }

  scrollToLineup(): void {
    document.getElementById('lineup')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  seatLabel(count: number): string {
    return count === 1 ? '1 seat left' : `${count} seats left`;
  }
}
