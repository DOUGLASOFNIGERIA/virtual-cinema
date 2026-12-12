import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@contracts";
import { api } from "./api";

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionState {
  session: Session | null;
  signedIn: boolean;
  signOut: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(api.session);

  useEffect(() => {
    const previous = api.config.onSessionChange;
    api.config.onSessionChange = (next) => {
      previous?.(next);
      setSession(next);
    };
    setSession(api.session);
    return () => {
      api.config.onSessionChange = previous;
    };
  }, []);

  const signOut = useCallback(async () => {
    await api.auth.logout();
    setSession(null);
  }, []);

  const refreshUser = useCallback(async () => {
    if (!api.session) return;
    try {
      const user = await api.auth.me();
      api.setSession({ ...api.session, user });
    } catch {
      /* the next 401 will sign the user out on its own */
    }
  }, []);

  const value = useMemo<SessionState>(
    () => ({ session, signedIn: Boolean(session), signOut, refreshUser }),
    [session, signOut, refreshUser],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used inside SessionProvider");
  return context;
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

type Tone = "gold" | "rose" | "jade";

interface Toast {
  id: number;
  message: string;
  tone: Tone;
}

interface ToastState {
  toasts: Toast[];
  toast: (message: string, tone?: Tone) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastState | null>(null);

let toastId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef<number[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, tone: Tone = "gold") => {
      const id = ++toastId;
      setToasts((current) => [...current.slice(-3), { id, message, tone }]);
      const timer = window.setTimeout(() => dismiss(id), 4600);
      timers.current.push(timer);
    },
    [dismiss],
  );

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  const value = useMemo(() => ({ toasts, toast, dismiss }), [toasts, toast, dismiss]);
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastState {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside ToastProvider");
  return context;
}

// ---------------------------------------------------------------------------
// Small data hook
// ---------------------------------------------------------------------------

interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

export function useAsync<T>(loader: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const latest = useRef(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    const ticket = ++latest.current;
    setLoading(true);
    setError(null);
    loaderRef
      .current()
      .then((result) => {
        if (ticket === latest.current) setData(result);
      })
      .catch((cause: unknown) => {
        if (ticket === latest.current) {
          setError(cause instanceof Error ? cause.message : "Something went wrong.");
        }
      })
      .finally(() => {
        if (ticket === latest.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { data, error, loading, reload: () => setNonce((value) => value + 1) };
}

// ---------------------------------------------------------------------------
// Animated number
// ---------------------------------------------------------------------------

export function useCountUp(target: number, duration = 900): number {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);

  useEffect(() => {
    const from = fromRef.current;
    const start = performance.now();
    let frame = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setValue(Math.round(from + (target - from) * eased));
      if (progress < 1) frame = requestAnimationFrame(tick);
      else fromRef.current = target;
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);

  return value;
}

export function useDebounced<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
