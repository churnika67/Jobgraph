import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { ApiError, Me, Notification, Q, gql, subscribe } from "./api";

interface Toast { id: number; text: string; to?: string }
interface Session {
  token: string | null;
  me: Me | null;
  loading: boolean;
  live: boolean;
  signIn: (token: string) => Promise<void>;
  signOut: () => void;
  refresh: () => Promise<void>;
  setMe: (me: Me) => void;
  toasts: Toast[];
  toast: (text: string, to?: string) => void;
  dismiss: (id: number) => void;
  /** Increments whenever a live notification arrives, so pages can refetch. */
  pulse: number;
}

const Ctx = createContext<Session | null>(null);
const KEY = "jobgraph.token";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(KEY));
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(!!token);
  const [live, setLive] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pulse, setPulse] = useState(0);

  const toast = useCallback((text: string, to?: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, to }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));

  const signOut = useCallback(() => {
    localStorage.removeItem(KEY);
    setToken(null);
    setMe(null);
  }, []);

  const load = useCallback(async (t: string) => {
    try {
      const d = await gql<{ me: Me | null }>(Q.me, {}, t);
      if (!d.me) return signOut();
      setMe(d.me);
    } catch (e) {
      if (e instanceof ApiError && e.code === "UNAUTHENTICATED") signOut();
    } finally {
      setLoading(false);
    }
  }, [signOut]);

  useEffect(() => {
    if (token) load(token);
  }, [token, load]);

  // Live notifications: a toast, a bump of the unread count, and a pulse pages can react to.
  useEffect(() => {
    if (!token) return;
    return subscribe<{ notificationAdded: Notification }>(
      Q.liveNotifications,
      token,
      (d) => {
        const n = d.notificationAdded;
        toast(n.message, n.job ? `/jobs/${n.job.id}` : undefined);
        setMe((m) => (m ? { ...m, unreadNotifications: m.unreadNotifications + 1 } : m));
        setPulse((p) => p + 1);
      },
      setLive,
    );
  }, [token, toast]);

  const value: Session = {
    token, me, loading, live, toasts, toast, dismiss, pulse, setMe,
    signIn: async (t) => {
      localStorage.setItem(KEY, t);
      setLoading(true);
      setToken(t);
      await load(t);
    },
    signOut,
    refresh: async () => { if (token) await load(token); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession must be used inside AuthProvider");
  return s;
}
