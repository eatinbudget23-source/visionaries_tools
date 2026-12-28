import { anthropicProvider } from "./ai/anthropic.ts";
import { openaiProvider } from "./ai/openai.ts";
import type { AiProvider } from "./ai/types.ts";
import { handle } from "./app.ts";
import { randomToken } from "./crypto.ts";
import { connect } from "./db.ts";
import { type Deps, logError } from "./deps.ts";
import { resendEmail } from "./email.ts";
import { dialog360Provider } from "./messaging/dialog360.ts";
import { metaProvider } from "./messaging/meta.ts";
import { metaSignup } from "./messaging/signup.ts";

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
  signup: env("META_APP_ID") && env("META_APP_SECRET") && env("META_SIGNUP_CONFIG_ID")
    ? metaSignup(env("META_APP_ID"), env("META_APP_SECRET"), env("META_SIGNUP_CONFIG_ID"), env("META_GRAPH_VERSION") || undefined) : null,
  async verifyUser(token) {
    const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, {
      headers: { authorization: `Bearer ${token}`, apikey: env("SUPABASE_ANON_KEY") },
    });
    if (!res.ok) return null;
    const user = await res.json();
    return user.id && user.email && user.email_confirmed_at ? { id: user.id, email: user.email } : null;
  },
  async createLogin(email) {
    const password = randomToken(12);
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/admin/users`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, apikey: key },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    if (res.ok) return password;
    const problem = await res.json().catch(() => ({}));
    if (problem.error_code === "email_exists") return null;
    throw new Error(`Could not create the sign-in: HTTP ${res.status} ${problem.error_code ?? ""}`);
  },
  sendEmail: env("RESEND_API_KEY") ? resendEmail(env("RESEND_API_KEY"), env("ALERT_EMAIL_FROM") || "Visionaries AI Studio <onboarding@resend.dev>") : null,
  background: (work) => EdgeRuntime.waitUntil(work),
  settings: {
    // Several addresses can be separated with commas.
    dashboardOrigins: (env("DASHBOARD_ORIGIN") || "https://eatinbudget23-source.github.io,https://ai.wevisionaries.com").split(",").map((o) => o.trim()),
    dashboardUrl: env("DASHBOARD_URL") || "https://eatinbudget23-source.github.io/visionaries_tools/",
    whatsappProduction: env("WHATSAPP_PRODUCTION_ENABLED") === "true",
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
