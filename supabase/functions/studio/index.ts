import { anthropicProvider } from "./ai/anthropic.ts";
import { openaiProvider } from "./ai/openai.ts";
import type { AiProvider } from "./ai/types.ts";
import { handle } from "./app.ts";
import { connect } from "./db.ts";
import { type Deps, logError } from "./deps.ts";
import { dialog360Provider } from "./messaging/dialog360.ts";
import { metaProvider } from "./messaging/meta.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

const env = (name: string) => Deno.env.get(name) ?? "";
const ai: Record<string, AiProvider | null> = {
  anthropic: env("ANTHROPIC_API_KEY") ? anthropicProvider(env("ANTHROPIC_API_KEY")) : null,
  openai: env("OPENAI_API_KEY") ? openaiProvider(env("OPENAI_API_KEY")) : null,
};

const deps: Deps = {
  db: connect(env("SUPABASE_DB_URL")),
  ai: (provider) => ai[provider] ?? null,
  messaging: { meta: metaProvider(env("META_GRAPH_VERSION") || undefined), dialog360: dialog360Provider() },
  async verifyUser(token) {
    const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, {
      headers: { authorization: `Bearer ${token}`, apikey: env("SUPABASE_ANON_KEY") },
    });
    if (!res.ok) return null;
    const user = await res.json();
    return user.id && user.email && user.email_confirmed_at ? { id: user.id, email: user.email } : null;
  },
  background: (work) => EdgeRuntime.waitUntil(work),
  settings: {
    dashboardOrigin: env("DASHBOARD_ORIGIN") || "https://eatinbudget23-source.github.io",
    platformLimitUsd: Number(env("PLATFORM_MONTHLY_AI_LIMIT_USD") || 10),
    debounceMs: 4000,
  },
};

// Tells the scheduled job where to find this function.
const url = `${env("SUPABASE_URL")}/functions/v1/studio/worker`;
deps.background(
  deps.db.system((tx) => tx`update studio.worker set url = ${url} where url <> ${url}`)
    .catch((error) => logError(deps.db, null, "startup", error)),
);

Deno.serve((req) => handle(req, deps));
