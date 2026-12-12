import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Link, NavLink, useLocation, useOutlet } from "react-router-dom";
import { APP_LINKS, initials } from "../api";
import { useSession, useToast } from "../state";

const EASE = [0.22, 1, 0.36, 1] as const;

const NAV = [
  { to: "/movies", label: "Now showing" },
  { to: "/parties", label: "Watch parties" },
  { to: "/dashboard", label: "Dashboard" },
];

function NavLinkItem({ to, label, onNavigate }: { to: string; label: string; onNavigate: () => void }) {
  return (
    <NavLink to={to} onClick={onNavigate} className={({ isActive }) => (isActive ? "is-active" : "")}>
      {label}
    </NavLink>
  );
}

function Toasts() {
  const { toasts, dismiss } = useToast();
  return (
    <div className="toast-stack" aria-live="polite" aria-atomic="false">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <motion.button
            key={toast.id}
            type="button"
            className={`toast toast--${toast.tone}`}
            onClick={() => dismiss(toast.id)}
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ duration: 0.28, ease: EASE }}
          >
            <span className="toast__dot" aria-hidden="true" />
            <span>{toast.message}</span>
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  );
}

export function Layout() {
  const location = useLocation();
  const outlet = useOutlet();
  const { session, signedIn, signOut } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const [curtain, setCurtain] = useState(() => {
    try {
      return sessionStorage.getItem("vc.curtain") !== "seen";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!curtain) return;
    try {
      sessionStorage.setItem("vc.curtain", "seen");
    } catch {
      /* private mode: the curtain simply plays every time */
    }
    const timer = window.setTimeout(() => setCurtain(false), 1800);
    return () => window.clearTimeout(timer);
  }, [curtain]);

  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="app">
      {curtain && (
        <div className="curtain" aria-hidden="true">
          <div className="curtain__glow" />
          <div className="curtain__panel curtain__panel--left" />
          <div className="curtain__panel curtain__panel--right" />
        </div>
      )}

      <header className="site-nav">
        <div className="vc-shell site-nav__inner">
          <Link to="/" className="wordmark">
            <span className="wordmark__marquee" aria-hidden="true">
              <i /> <i /> <i />
            </span>
            Virtual Cinema
          </Link>

          <nav className={`nav-links${menuOpen ? " is-open" : ""}`} aria-label="Sections">
            {NAV.map((item) => (
              <NavLinkItem key={item.to} to={item.to} label={item.label} onNavigate={closeMenu} />
            ))}
            <a href={APP_LINKS.boxoffice} onClick={closeMenu}>
              Box office
            </a>
            <a href={APP_LINKS.party} onClick={closeMenu}>
              Party rooms
            </a>
          </nav>

          <div className="nav-spacer" />

          <div className="nav-actions">
            {signedIn && session ? (
              <>
                <div className="nav-user">
                  <span className="avatar">{initials(session.user.displayName)}</span>
                  <span className="nav-user__name">{session.user.displayName}</span>
                </div>
                <button type="button" className="vc-btn vc-btn--ghost vc-btn--sm" onClick={() => void signOut()}>
                  Sign out
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="vc-btn vc-btn--ghost vc-btn--sm">
                  Sign in
                </Link>
                <Link to="/signup" className="vc-btn vc-btn--gold vc-btn--sm">
                  Create account
                </Link>
              </>
            )}
            <button
              type="button"
              className="vc-btn vc-btn--ghost vc-btn--sm nav-menu-btn"
              aria-expanded={menuOpen}
              aria-label="Toggle navigation"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? "Close" : "Menu"}
            </button>
          </div>
        </div>
      </header>

      <AnimatePresence mode="wait" initial={false}>
        <motion.main
          key={location.pathname}
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.32, ease: EASE }}
        >
          {outlet}
        </motion.main>
      </AnimatePresence>

      <footer className="site-footer">
        <div className="vc-shell site-footer__inner">
          <p>Virtual Cinema — watch films with the people you love, wherever they are.</p>
          <div className="footer-links">
            <Link to="/movies">Now showing</Link>
            <a href={APP_LINKS.boxoffice}>Box office</a>
            <a href={APP_LINKS.party}>Party rooms</a>
            <Link to="/signup">Create account</Link>
          </div>
        </div>
      </footer>

      <Toasts />
    </div>
  );
}
