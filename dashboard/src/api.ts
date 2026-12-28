import { createClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { API, SUPABASE_KEY, SUPABASE_URL } from "./config.ts";
import { nearDatabase } from "./region.ts";

const supabase = SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY) : null;
const DEV_USER = "studio-dev-user"; // Only the local development server accepts this.

export async function getToken(): Promise<string | null> {
  if (!supabase) return sessionStorage.getItem(DEV_USER);
  return (await supabase.auth.getSession()).data.session?.access_token ?? null;
}

export async function signIn(email: string, password: string): Promise<void> {
  if (!supabase) return sessionStorage.setItem(DEV_USER, email);
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
}

export async function changePassword(password: string): Promise<void> {
  if (!supabase) throw new Error("The local test server has no passwords.");
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw new Error(error.message);
}

export async function signOut(): Promise<void> {
  if (supabase) await supabase.auth.signOut();
  else sessionStorage.removeItem(DEV_USER);
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// deno-lint-ignore no-explicit-any
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await getToken();
  const res = await fetch(nearDatabase(`${API}/admin${path}`), {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token ?? ""}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  if (!res) throw new ApiError(0, "The studio server cannot be reached. Check your connection.");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data;
}

/** Loads data and, if `everyMs` is given, refreshes it while the page is visible, or always with `evenHidden`. */
export function useApi<T>(path: string | null, everyMs = 0, evenHidden = false) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const next = await api<T>("GET", path);
      if (current.current === path) {
        setData(next);
        setError("");
      }
    } catch (e) {
      if (current.current === path) setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    setData(null);
    setError("");
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!everyMs) return;
    const timer = setInterval(() => (evenHidden || !document.hidden) && void reload(), everyMs);
    return () => clearInterval(timer);
  }, [reload, everyMs, evenHidden]);
  return { data, error, reload };
}

export interface Business {
  id: string; name: string; slug: string; status: "active" | "inactive"; ai_paused: boolean;
  description: string; tone: string; greeting: string;
  intents: { key: string; description: string }[];
  lead_fields: { key: string; label: string; required: boolean }[];
  links: { label: string; url: string }[];
  ai_provider: string; ai_model: string; ai_effort: string; monthly_limit_usd: number; retention_days: number;
  resume_after_minutes: number | null; alert_emails: string[];
}
export interface Summary extends Pick<Business, "id" | "name" | "slug" | "status" | "ai_paused" | "ai_provider" | "ai_model" | "monthly_limit_usd"> {
  client: string; client_id: string; level: "admin" | "manager" | "agent";
  /** Chats with an open request, and the open requests in all of them. */
  waiting: number; open_requests: number; whatsapp_problems: number; conversations_7d: number; qualified_leads: number; pending_knowledge: number; approved_knowledge: number; spend_usd: number;
}
export interface Overview {
  businesses: Summary[];
  /** Only for platform admins. */
  platform: { spend_usd: number; limit_usd: number } | null;
}
export interface Models {
  models: { provider: string; model: string; label: string; input_usd: number; output_usd: number; verified_on: string; source_url: string }[];
  keys: Record<string, boolean>;
}
export interface Staff { email: string; role: "admin" | "member" }
