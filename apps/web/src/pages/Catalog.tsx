import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAsync, useDebounced } from "../state";
import { EmptyState, ErrorNote, MovieTile, SkeletonCards } from "../components/ui";

const SORTS = [
  { value: "featured", label: "Featured" },
  { value: "newest", label: "Newest" },
  { value: "rating", label: "Best rated" },
  { value: "title", label: "A to Z" },
  { value: "runtime", label: "Shortest" },
];

const PAGE_SIZE = 12;

export function Catalog() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const genre = params.get("genre") ?? "";
  const sort = params.get("sort") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

  const [search, setSearch] = useState(q);
  const debouncedSearch = useDebounced(search, 400);
  const [genres, setGenres] = useState<string[]>([]);

  useEffect(() => {
    setSearch(q);
  }, [q]);

  useEffect(() => {
    const target = debouncedSearch.trim();
    setParams(
      (previous) => {
        if ((previous.get("q") ?? "") === target) return previous;
        const next = new URLSearchParams(previous);
        if (target) next.set("q", target);
        else next.delete("q");
        next.delete("page");
        return next;
      },
      { replace: true },
    );
  }, [debouncedSearch, setParams]);

  const list = useAsync(
    () =>
      api.movies.list({
        query: q,
        genre,
        sort: sort || (q ? "relevance" : "featured"),
        page,
        limit: PAGE_SIZE,
      }),
    [q, genre, sort, page],
  );

  useEffect(() => {
    const items = list.data?.items;
    if (!items?.length) return;
    setGenres((previous) => {
      const merged = new Set(previous);
      items.forEach((movie) => movie.genres.forEach((name) => merged.add(name)));
      return Array.from(merged).sort((a, b) => a.localeCompare(b));
    });
  }, [list.data]);

  function patch(next: Record<string, string | null>) {
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(next)) {
        if (value === null || value === "") updated.delete(key);
        else updated.set(key, value);
      }
      return updated;
    });
  }

  const activeGenre = genre || "";
  const activeSort = sort || (q ? "relevance" : "featured");
  const items = list.data?.items ?? [];
  const total = items.length;

  return (
    <div className="page vc-shell">
      <div className="dash-head">
        <div>
          <span className="vc-eyebrow">The programme</span>
          <h1>What is showing</h1>
          <p className="vc-dim">Search the catalogue, then take a seat or open a screening room.</p>
        </div>
        <div className="result-count">{list.data?.cached ? "Served from the edge" : "Live from the box office"}</div>
      </div>

      <div className="catalog-toolbar">
        <div className="search-field">
          <span className="search-field__icon" aria-hidden="true">
            ⌕
          </span>
          <input
            className="vc-input"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search titles, taglines, moods…"
            aria-label="Search films"
          />
          <span className="search-field__status">{list.loading ? "Searching…" : `${total} on this page`}</span>
        </div>

        <div className="toolbar-row">
          <div className="chips" role="group" aria-label="Genres">
            <button
              type="button"
              className={`vc-chip${activeGenre === "" ? " is-active" : ""}`}
              aria-pressed={activeGenre === ""}
              onClick={() => patch({ genre: null, page: null })}
            >
              All genres
            </button>
            {genres.map((name) => (
              <button
                key={name}
                type="button"
                className={`vc-chip${activeGenre === name ? " is-active" : ""}`}
                aria-pressed={activeGenre === name}
                onClick={() => patch({ genre: activeGenre === name ? null : name, page: null })}
              >
                {name}
              </button>
            ))}
          </div>

          <label className="vc-field" style={{ minWidth: 176 }}>
            <span className="vc-sr">Sort order</span>
            <select
              className="vc-select"
              value={activeSort}
              onChange={(event) => {
                const value = event.target.value;
                patch({ sort: value === (q ? "relevance" : "featured") ? null : value, page: null });
              }}
            >
              {q ? <option value="relevance">Best match</option> : null}
              {SORTS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {list.loading ? <SkeletonCards count={8} /> : null}

      {list.error ? <ErrorNote message={list.error} onRetry={list.reload} /> : null}

      {!list.loading && !list.error && items.length === 0 ? (
        <EmptyState
          glyph="⌕"
          title="Nothing in that frame"
          action={
            <button
              type="button"
              className="vc-btn vc-btn--ghost vc-btn--sm"
              onClick={() => {
                setSearch("");
                setParams(new URLSearchParams(), { replace: true });
              }}
            >
              Clear the filters
            </button>
          }
        >
          Try a different title or genre{q ? ` than “${q}”` : ""}.
        </EmptyState>
      ) : null}

      {items.length ? (
        <motion.div className="rail" layout>
          {items.map((movie, index) => (
            <MovieTile key={movie.id} movie={movie} index={index} />
          ))}
        </motion.div>
      ) : null}

      {items.length ? (
        <div className="row row--between wrap" style={{ marginTop: "2rem" }}>
          <button
            type="button"
            className="vc-btn vc-btn--ghost vc-btn--sm"
            disabled={page <= 1 || list.loading}
            onClick={() => patch({ page: String(page - 1) })}
          >
            ← Previous
          </button>
          <span className="result-count">Page {page}</span>
          <button
            type="button"
            className="vc-btn vc-btn--ghost vc-btn--sm"
            disabled={!list.data?.hasMore || list.loading}
            onClick={() => patch({ page: String(page + 1) })}
          >
            Next →
          </button>
        </div>
      ) : null}
    </div>
  );
}
