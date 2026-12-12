import { Link } from "react-router-dom";

export function NotFound() {
  return (
    <div className="auth-wrap vc-shell">
      <div className="vc-card vc-grain auth-card vc-center" style={{ display: "grid", gap: "1rem", justifyItems: "center" }}>
        <span className="vc-eyebrow">Reel missing</span>
        <h1 style={{ fontSize: "clamp(2.5rem, 8vw, 4rem)" }}>404</h1>
        <p className="vc-dim">
          This corridor does not lead anywhere. The house lights are still on, though.
        </p>
        <div className="row wrap" style={{ justifyContent: "center", gap: "0.6rem" }}>
          <Link to="/" className="vc-btn vc-btn--gold">
            Back to the lobby
          </Link>
          <Link to="/movies" className="vc-btn vc-btn--ghost">
            See what is showing
          </Link>
        </div>
      </div>
    </div>
  );
}
