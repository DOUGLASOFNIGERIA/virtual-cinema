import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { MovieCard, Showtime } from '@contracts/index';
import { ApiService, asUiError } from '../../core/api.service';
import { durationLabel, genreLabel, money, showtimeStamp, titleCase } from '../../core/format';
import { PosterComponent } from '../../shared/poster.component';

interface FilmView {
  movie: MovieCard;
  screenings: Showtime[];
  next: Showtime | null;
}

const SORTS = [
  { value: 'featured', label: 'Featured' },
  { value: 'newest', label: 'Newest' },
  { value: 'rating', label: 'Critics' },
  { value: 'title', label: 'A–Z' },
] as const;

@Component({
  selector: 'app-films-page',
  standalone: true,
  imports: [RouterLink, PosterComponent],
  templateUrl: './films.page.html',
  styleUrl: './films.page.css',
})
export class FilmsPage implements OnInit {
  private readonly api = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly sortOptions = SORTS;
  readonly films = signal<FilmView[]>([]);
  readonly genres = signal<string[]>([]);
  readonly query = signal('');
  readonly genre = signal('');
  readonly sort = signal<string>('featured');
  readonly loading = signal(true);
  readonly refreshing = signal(false);
  readonly error = signal<string | null>(null);
  readonly code = signal<string | null>(null);

  readonly genreLabel = genreLabel;
  readonly durationLabel = durationLabel;
  readonly money = money;
  readonly titleCase = titleCase;

  private showtimes = signal<Showtime[]>([]);
  private debounce?: ReturnType<typeof setTimeout>;
  private sequence = 0;

  readonly counts = computed(() => ({
    films: this.films().length,
    withScreenings: this.films().filter((film) => film.screenings.length > 0).length,
  }));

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
          sort: this.sort(),
          limit: 48,
        }),
        needsSchedule ? this.api.client.showtimes.list({ limit: 100 }) : Promise.resolve(null),
      ]);
      if (sequence !== this.sequence) return;

      if (schedule) this.showtimes.set(schedule.items ?? []);
      if (first) {
        this.genres.set([...new Set((page.items ?? []).flatMap((movie) => movie.genres ?? []))].sort());
      }

      const times = this.showtimes();
      this.films.set(
        (page.items ?? []).map((movie) => {
          const screenings = times
            .filter((showtime) => showtime.movie?.id === movie.id)
            .sort((a, b) => showtimeStamp(a.startsAt).iso.localeCompare(showtimeStamp(b.startsAt).iso));
          return { movie, screenings, next: screenings[0] ?? null };
        }),
      );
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
    this.query.set((event.target as HTMLInputElement).value);
    this.refreshing.set(true);
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.load(false), 320);
  }

  toggleGenre(slug: string): void {
    this.genre.set(this.genre() === slug ? '' : slug);
    void this.load(false);
  }

  onSort(event: Event): void {
    this.sort.set((event.target as HTMLSelectElement).value);
    void this.load(false);
  }

  clearAll(): void {
    this.query.set('');
    this.genre.set('');
    this.sort.set('featured');
    void this.load(false);
  }

  retry(): void {
    void this.load(this.films().length === 0);
  }

  nextLabel(film: FilmView): string {
    if (!film.next) return 'No screenings listed';
    const stamp = showtimeStamp(film.next.startsAt);
    return `${stamp.day} · ${stamp.time}`;
  }
}
