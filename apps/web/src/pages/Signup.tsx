import { useEffect, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { ApiError } from "@contracts";
import { api } from "../api";
import { useDebounced, useSession, useToast } from "../state";
import { CodeInput } from "../components/CodeInput";
import { Spinner } from "../components/ui";

const EASE = [0.22, 1, 0.36, 1] as const;

const TIMEZONES = [
  "Africa/Lagos",
  "Africa/Accra",
  "Africa/Nairobi",
  "Africa/Johannesburg",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];

type Step = "details" | "verify" | "welcome";
type HandleState = "idle" | "checking" | "free" | "taken" | "invalid";

function strengthOf(password: string): { score: number; label: string } {
  let score = 0;
  if (password.length >= 10) score += 1;
  if (password.length >= 14) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  const capped = Math.min(4, score);
  return { score: capped, label: ["Too short", "Weak", "Fair", "Strong", "Excellent"][capped] };
}

export function Signup() {
  const { signedIn } = useSession();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [step, setStep] = useState<Step>("details");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [timezone, setTimezone] = useState("Africa/Lagos");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [userId, setUserId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [resending, setResending] = useState(false);

  const debouncedHandle = useDebounced(handle, 450);
  const [handleState, setHandleState] = useState<HandleState>("idle");

  useEffect(() => {
    const candidate = debouncedHandle.trim().toLowerCase();
    if (!candidate) {
      setHandleState("idle");
      return;
    }
    if (!/^[a-z0-9_]{3,24}$/.test(candidate)) {
      setHandleState("invalid");
      return;
    }
    let cancelled = false;
    setHandleState("checking");
    api.auth
      .handleAvailable(candidate)
      .then((result) => {
        if (!cancelled) setHandleState(result.available ? "free" : "taken");
      })
      .catch(() => {
        if (!cancelled) setHandleState("idle");
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedHandle]);

  if (signedIn && step === "details") return <Navigate to="/dashboard" replace />;

  const strength = strengthOf(password);

  async function submitDetails(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.auth.signup({
        email: email.trim(),
        password,
        displayName: displayName.trim(),
        handle: handle.trim() ? handle.trim().toLowerCase() : undefined,
        timezone,
      });
      setUserId(result.userId);
      if (result.devCode) setDevCode(result.devCode);
      setStep("verify");
      toast(result.userId ? "Check your inbox for the six-digit code." : result.message, "gold");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not create the account.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6) return;
    setVerifying(true);
    setCodeError(null);
    try {
      await api.auth.verifyEmail({
        userId: userId ?? undefined,
        email: email.trim(),
        code,
      });
      setStep("welcome");
    } catch (cause) {
      setCodeError(cause instanceof ApiError ? cause.message : "That code did not work.");
      setCode("");
    } finally {
      setVerifying(false);
    }
  }

  async function resend() {
    setResending(true);
    try {
      const result = await api.auth.resendCode(email.trim());
      if (result.devCode) setDevCode(result.devCode);
      toast(result.devCode ? `New development code: ${result.devCode}` : result.message, "jade");
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : "Could not resend the code.", "rose");
    } finally {
      setResending(false);
    }
  }

  const handleHint =
    handleState === "checking"
      ? "Checking availability…"
      : handleState === "free"
        ? "That handle is yours."
        : handleState === "taken"
          ? "Taken. Try another."
          : handleState === "invalid"
            ? "3–24 characters: lowercase letters, numbers, underscore."
            : "Optional. We will invent one from your email if you skip it.";

  return (
    <div className="auth-wrap vc-shell">
      <motion.div
        className="vc-card vc-grain vc-card--glow auth-card auth-card--wide"
        initial={{ opacity: 0, y: 28, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.55, ease: EASE }}
      >
        <div className="auth-head">
          <span className="vc-eyebrow">
            {step === "details" ? "Step one of three" : step === "verify" ? "Step two of three" : "Step three of three"}
          </span>
          <h1>
            {step === "details"
              ? "Take your seat"
              : step === "verify"
                ? "Confirm your email"
                : "The doors are open"}
          </h1>
          <p className="vc-dim" style={{ fontSize: "0.9rem" }}>
            {step === "details"
              ? "One account covers tickets, the concessions stand and every screening room."
              : step === "verify"
                ? `We sent a six-digit code to ${email}. It expires in a few minutes.`
                : "Your account is confirmed and signed in. Welcome to Virtual Cinema."}
          </p>
          <div className="seat-progress" aria-hidden="true">
            {(["details", "verify", "welcome"] as Step[]).map((stage, index) => {
              const order = ["details", "verify", "welcome"].indexOf(step);
              return <i key={stage} className={index <= order ? "is-done" : ""} />;
            })}
          </div>
        </div>

        <AnimatePresence mode="wait">
          {step === "details" ? (
            <motion.form
              key="details"
              className="stack"
              onSubmit={submitDetails}
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -18 }}
              transition={{ duration: 0.28, ease: EASE }}
            >
              <div className="auth-grid">
                <label className="vc-field span-2">
                  <span>Display name</span>
                  <input
                    className="vc-input"
                    required
                    minLength={2}
                    maxLength={60}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    placeholder="How your friends will see you"
                  />
                </label>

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
                  <span>Handle</span>
                  <input
                    className="vc-input"
                    value={handle}
                    onChange={(event) => setHandle(event.target.value.replace(/\s/g, "").toLowerCase())}
                    placeholder="ada"
                    pattern="[a-z0-9_]{3,24}"
                    aria-invalid={handleState === "taken" || handleState === "invalid" || undefined}
                  />
                  <span
                    className={`vc-hint ${handleState === "free" ? "field-ok" : handleState === "taken" || handleState === "invalid" ? "field-bad" : ""}`}
                  >
                    {handleHint}
                  </span>
                </label>

                <label className="vc-field">
                  <span>Password</span>
                  <input
                    className="vc-input"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={10}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="At least 10 characters"
                  />
                  <span className="strength">
                    <i
                      style={{
                        width: `${(strength.score / 4) * 100}%`,
                        background: strength.score >= 3 ? "var(--vc-jade)" : undefined,
                      }}
                    />
                  </span>
                  <span className="vc-hint">{password ? strength.label : "Use a phrase you will remember."}</span>
                </label>

                <label className="vc-field">
                  <span>Timezone</span>
                  <select className="vc-select" value={timezone} onChange={(event) => setTimezone(event.target.value)}>
                    {TIMEZONES.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone.replace("_", " ")}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {error ? <p className="vc-error">{error}</p> : null}

              <button
                type="submit"
                className="vc-btn vc-btn--gold vc-btn--block"
                disabled={busy || handleState === "taken" || strength.score < 1}
              >
                {busy ? <Spinner /> : null}
                {busy ? "Saving your seat" : "Send my code"}
              </button>

              <div className="dev-note">
                <span>Already have a seat?</span>
                <Link to="/login" className="demo-fill" style={{ textDecoration: "none" }}>
                  Sign in instead
                </Link>
              </div>
            </motion.form>
          ) : null}

          {step === "verify" ? (
            <motion.form
              key="verify"
              className="stack"
              onSubmit={verify}
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -18 }}
              transition={{ duration: 0.28, ease: EASE }}
            >
              <CodeInput value={code} onChange={setCode} autoFocus invalid={Boolean(codeError)} />

              {devCode ? (
                <div className="dev-note">
                  <span>Development code:</span>
                  <strong className="vc-mono">{devCode}</strong>
                  <button type="button" className="demo-fill" onClick={() => setCode(devCode)}>
                    fill it in
                  </button>
                </div>
              ) : (
                <p className="vc-hint" style={{ textAlign: "center" }}>
                  Nothing yet? Check the spam folder before trying again.
                </p>
              )}

              {codeError ? <p className="vc-error">{codeError}</p> : null}

              <button type="submit" className="vc-btn vc-btn--gold vc-btn--block" disabled={verifying || code.length !== 6}>
                {verifying ? <Spinner /> : null}
                {verifying ? "Checking the code" : "Confirm and enter"}
              </button>

              <div className="row row--between wrap" style={{ fontSize: "0.84rem" }}>
                <button type="button" className="vc-link-btn" onClick={() => void resend()} disabled={resending}>
                  {resending ? "Sending…" : "Send a new code"}
                </button>
                <button type="button" className="vc-link-btn" onClick={() => setStep("details")}>
                  Change the address
                </button>
              </div>
            </motion.form>
          ) : null}

          {step === "welcome" ? (
            <motion.div
              key="welcome"
              className="stack"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.4, ease: EASE }}
            >
              <div className="welcome-burst" aria-hidden="true">
                {Array.from({ length: 14 }, (_, index) => (
                  <i key={index} style={{ ["--i" as string]: index }} />
                ))}
                <span className="welcome-burst__seal">✦</span>
              </div>
              <p className="vc-center vc-dim">Your seat is saved and your inbox is confirmed.</p>
              <button type="button" className="vc-btn vc-btn--gold vc-btn--block" onClick={() => navigate("/dashboard")}>
                Enter the lobby
              </button>
              <button
                type="button"
                className="vc-btn vc-btn--ghost vc-btn--block"
                onClick={() => navigate("/movies")}
              >
                See what is showing
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
