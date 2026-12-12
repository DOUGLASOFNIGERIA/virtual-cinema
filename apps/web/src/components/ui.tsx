import { useEffect, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Link } from "react-router-dom";
import type { MovieCard as MovieCardType, PartyStatus } from "@contracts";
import { initials } from "../api";

const EASE = [0.22, 1, 0.36, 1] as const;

export interface PosterMeta {
  title: string;
  accentHex?: string;
  releaseYear?: number;
  criticScore?: number | null;
  isFeatured?: boolean;
}

/** Generative poster: the product has no artwork hosts, so the accent colour
 *  and the title carry the identity. */
export function PosterArt({ meta, className = "" }: { meta: PosterMeta; className?: string }) {
  const accent = meta.accentHex ?? "#e9b44c";
  const style = { "--accent": accent } as CSSProperties;

  return (
    <div className={`poster-art ${className}`.trim()} style={style}>
      <span className="poster-art__wash" />
      <span className="poster-art__rings" />
      <span className="poster-art__glyph" aria-hidden="true">
        {initials(meta.title)}
      </span>
      {meta.releaseYear ? <span className="poster-art__year">{meta.releaseYear}</span> : null}
      {typeof meta.criticScore === "number" ? (
        <span className="poster-art__score">{meta.criticScore}%</span>
      ) : null}
      <span className="poster-art__title">{meta.title}</span>
    </div>
  );
}

export function MovieTile({ movie, index = 0 }: { movie: MovieCardType; index?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 22 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: Math.min(index * 0.05, 0.4), ease: EASE }}
    >
      <Link to={`/movies/${movie.slug}`} className="poster-card">
        <PosterArt meta={movie} />
        <div className="poster-meta">
          <span className="poster-name">{movie.title}</span>
          <span>{movie.runtimeMinutes}m</span>
        </div>
        <div className="poster-meta">
          <span>{movie.genres.slice(0, 2).join(" · ") || movie.ageRating}</span>
          <span>{movie.ageRating}</span>
        </div>
      </Link>
    </motion.div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled",
  live: "Live now",
  ended: "Ended",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<string, string> = {
  scheduled: "vc-badge--gold",
  live: "vc-badge--live",
  ended: "vc-badge--muted",
  cancelled: "vc-badge--rose",
};

export function StatusBadge({ status }: { status: PartyStatus | string }) {
  return (
    <span className={`vc-badge ${STATUS_TONE[status] ?? "vc-badge--muted"}`}>
      {status === "live" ? <i className="live-dot" aria-hidden="true" /> : null}
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  eyebrow,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  eyebrow?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="modal-backdrop"
          onClick={onClose}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <motion.div
            className="vc-card vc-grain modal"
            style={wide ? { width: "min(760px, 100%)" } : undefined}
            role="dialog"
            aria-modal="true"
            aria-label={title ?? "Dialog"}
            onClick={(event) => event.stopPropagation()}
            initial={{ opacity: 0, y: 26, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.98 }}
            transition={{ duration: 0.3, ease: EASE }}
          >
            <button type="button" className="vc-btn vc-btn--ghost vc-btn--sm modal__close" onClick={onClose}>
              Close
            </button>
            {eyebrow ? <span className="vc-eyebrow">{eyebrow}</span> : null}
            {title ? <h2 style={{ fontSize: "1.6rem" }}>{title}</h2> : null}
            {children}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function Spinner() {
  return <span className="vc-spinner" role="status" aria-label="Loading" />;
}

export function EmptyState({
  glyph = "✦",
  title,
  children,
  action,
}: {
  glyph?: string;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty__glyph" aria-hidden="true">
        {glyph}
      </span>
      <strong style={{ fontFamily: "var(--vc-font-display)", fontSize: "1.15rem", color: "var(--vc-cream)" }}>
        {title}
      </strong>
      {children ? <p style={{ maxWidth: "46ch" }}>{children}</p> : null}
      {action}
    </div>
  );
}

export function SkeletonCards({ count = 6 }: { count?: number }) {
  return (
    <div className="rail" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton skeleton--poster" />
      ))}
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="empty" role="alert">
      <span className="empty__glyph" aria-hidden="true">
        ⚠
      </span>
      <strong style={{ color: "var(--vc-cream)" }}>That did not work</strong>
      <p>{message}</p>
      {onRetry ? (
        <button type="button" className="vc-btn vc-btn--ghost vc-btn--sm" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function DayBadge({ value }: { value: string | null }) {
  if (!value) return <span className="vc-dim">Tonight</span>;
  const normalised = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(normalised);
  if (Number.isNaN(date.getTime())) return <span>{value}</span>;
  return (
    <span>
      {new Intl.DateTimeFormat("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date)}
    </span>
  );
}
