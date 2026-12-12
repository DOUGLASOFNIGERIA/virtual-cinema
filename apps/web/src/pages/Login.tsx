import { useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "@contracts";
import { DEMO, api } from "../api";
import { useSession, useToast } from "../state";
import { CodeInput } from "../components/CodeInput";
import { Spinner } from "../components/ui";

const EASE = [0.22, 1, 0.36, 1] as const;

export function Login() {
  const { signedIn } = useSession();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") ?? "/dashboard";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);

  if (signedIn) return <Navigate to={next} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.auth.login({ email: email.trim(), password });
      navigate(next, { replace: true });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "EMAIL_NOT_VERIFIED") {
        const address = typeof cause.details?.email === "string" ? cause.details.email : email.trim();
        setPendingEmail(address);
        setError(null);
        toast("Confirm your email to finish signing in.", "gold");
        try {
          const resent = await api.auth.resendCode(address);
          if (resent.devCode) setDevCode(resent.devCode);
        } catch {
          /* the code on file may still be valid */
        }
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not sign in right now.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!pendingEmail || code.length !== 6) return;
    setVerifying(true);
    setCodeError(null);
    try {
      await api.auth.verifyEmail({ email: pendingEmail, code });
      navigate(next, { replace: true });
    } catch (cause) {
      setCodeError(cause instanceof ApiError ? cause.message : "That code did not work.");
      setCode("");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="auth-wrap vc-shell">
      <motion.div
        className="vc-card vc-grain vc-card--glow auth-card"
        initial={{ opacity: 0, y: 28, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.55, ease: EASE }}
      >
        <div className="auth-head">
          <span className="vc-eyebrow">Good evening</span>
          <h1>{pendingEmail ? "One more step" : "Sign in to the cinema"}</h1>
          <p className="vc-dim" style={{ fontSize: "0.9rem" }}>
            {pendingEmail
              ? `Enter the six-digit code we sent to ${pendingEmail}.`
              : "Your tickets, wallet and screening rooms are behind this door."}
          </p>
        </div>

        {pendingEmail ? (
          <form className="stack" onSubmit={verify}>
            <CodeInput value={code} onChange={setCode} autoFocus invalid={Boolean(codeError)} />
            {devCode ? (
              <div className="dev-note">
                <span>Development code:</span>
                <strong className="vc-mono">{devCode}</strong>
                <button type="button" className="demo-fill" onClick={() => setCode(devCode)}>
                  fill it in
                </button>
              </div>
            ) : null}
            {codeError ? <p className="vc-error">{codeError}</p> : null}
            <button
              type="submit"
              className="vc-btn vc-btn--gold vc-btn--block"
              disabled={verifying || code.length !== 6}
            >
              {verifying ? <Spinner /> : null}
              {verifying ? "Checking the code" : "Confirm and enter"}
            </button>
            <button
              type="button"
              className="vc-link-btn"
              onClick={() => {
                setPendingEmail(null);
                setCode("");
                setCodeError(null);
              }}
            >
              Use a different account
            </button>
          </form>
        ) : (
          <form className="stack" onSubmit={submit}>
            <label className="vc-field">
              <span>Email</span>
              <input
                className="vc-input"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <label className="vc-field">
              <div className="field-row">
                <span>Password</span>
              </div>
              <input
                className="vc-input"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Your password"
                aria-invalid={Boolean(error) || undefined}
              />
            </label>

            {error ? <p className="vc-error">{error}</p> : null}

            <button type="submit" className="vc-btn vc-btn--gold vc-btn--block" disabled={busy}>
              {busy ? <Spinner /> : null}
              {busy ? "Opening the door" : "Sign in"}
            </button>

            <div className="dev-note">
              <span>Just looking around?</span>
              <button
                type="button"
                className="demo-fill"
                onClick={() => {
                  setEmail(DEMO.email);
                  setPassword(DEMO.password);
                }}
              >
                Use the demo account
              </button>
            </div>
          </form>
        )}

        <div className="auth-alt">
          <span>New here?</span>
          <Link to="/signup">Create an account</Link>
          <span>·</span>
          <Link to="/movies">Browse without signing in</Link>
        </div>
      </motion.div>
    </div>
  );
}
