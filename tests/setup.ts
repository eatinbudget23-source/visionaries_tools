import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";
import type { AiProvider, AiRequest } from "../supabase/functions/studio/ai/types.ts";
import { handle } from "../supabase/functions/studio/app.ts";
import { hmacSha256 } from "../supabase/functions/studio/crypto.ts";
import { connect } from "../supabase/functions/studio/db.ts";
import type { Deps } from "../supabase/functions/studio/deps.ts";
import type { Email } from "../supabase/functions/studio/email.ts";
import type { Draft } from "../supabase/functions/studio/engine/prompt.ts";
import { dialog360Provider } from "../supabase/functions/studio/messaging/dialog360.ts";
import { metaProvider } from "../supabase/functions/studio/messaging/meta.ts";

const SERVER = process.env.TEST_DATABASE_SERVER ?? "postgres://postgres@127.0.0.1:54329";

// Stands in for Supabase Vault, which plain Postgres does not have. It does not encrypt.
const VAULT_STUB = `
create schema vault;
create table vault.secrets (id uuid primary key default gen_random_uuid(), secret text, name text unique, description text);
create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(s text, n text, d text) returns uuid language sql as
  $$ insert into vault.secrets (secret, name, description) values (s, n, d) returning id $$;
create function vault.update_secret(i uuid, s text) returns void language sql as $$ update vault.secrets set secret = s where id = i $$;`;

export async function freshDatabase(name: string): Promise<string> {
  const server = postgres(`${SERVER}/postgres`, { max: 1, onnotice: () => {} });
  await server.unsafe(`drop database if exists ${name} with (force)`);
  await server.unsafe(`create database ${name}`);
  // Roles belong to the whole server, so test files running side by side would race to create it.
  await server.unsafe(`do $$ begin create role studio_app nologin noinherit; exception when duplicate_object or unique_violation then null; end $$`);
  await server.end();
  const url = `${SERVER}/${name}`;
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql.unsafe(VAULT_STUB);
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) {
    if (!file.includes("schedule")) await sql.unsafe(readFileSync(new URL(file, dir), "utf8"));
  }
  await sql.end();
  return url;
}

export const draft = (d: Partial<Draft> = {}): Draft => ({
  language: "en", request_type: "general", intent: "customer_support", used_entries: [], reply: "Hello! How can I help?",
  handover: false, handover_reason: "", order_number: "", lead_kind: "none", lead_fields: [], summary: "", ...d,
});

export const DASHBOARD = "https://studio.example";
export const APP_SECRET = "meta-app-secret";

export async function studio(name: string) {
  const url = await freshDatabase(name);
  const sql = postgres(url, { max: 2, onnotice: () => {} });
  const background: Promise<unknown>[] = [];
  const state = {
    /** Next model outputs, in order. A function can look at the request. The last one repeats. */
    drafts: [draft()] as (Draft | null | Error | ((r: AiRequest) => Draft | Promise<Draft>))[],
    aiCalls: [] as AiRequest[],
    sent: [] as { url: string; headers: Record<string, string>; body: { to: string; text: { body: string } } }[],
    emails: [] as Email[],
    /** Answers from WhatsApp. Empty means every send succeeds. */
    sendReplies: [] as (Response | Error)[],
  };
  const ai: AiProvider = {
    async generate(request) {
      state.aiCalls.push(request);
      const next = state.drafts.length > 1 ? state.drafts.shift()! : state.drafts[0];
      if (next instanceof Error) throw next;
      return { data: typeof next === "function" ? await next(request) : next, usage: { input: 1000, cachedInput: 2000, cacheWrite: 0, output: 200 } };
    },
  };
  let sends = 0; // Counted apart from `sent`, which tests reset, because WhatsApp IDs never repeat.
  const fetcher = (async (to: string, init: RequestInit) => {
    state.sent.push({ url: String(to), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body ?? "null")) });
    const next = state.sendReplies.shift();
    if (next instanceof Error) throw next;
    return next ?? Response.json({ messages: [{ id: `wamid.out.${++sends}` }] });
  }) as typeof fetch;

  const deps: Deps = {
    db: connect(url, 6),
    ai: (provider) => (provider === "anthropic" || provider === "openai" ? ai : null),
    messaging: { meta: metaProvider("v26.0", fetcher), dialog360: dialog360Provider(fetcher) },
    signup: null,
    verifyUser: async (token) => (token.includes("@") ? { id: uuidFor(token), email: token } : null),
    background: (work) => void background.push(work),
    sendEmail: async (email) => void state.emails.push(email),
    createLogin: async (email) => (email.startsWith("existing") ? null : "first-password"),
    settings: { dashboardOrigins: [DASHBOARD], dashboardUrl: `${DASHBOARD}/`, whatsappProduction: false, platformLimitUsd: 100, debounceMs: 0 },
  };
  await sql`update studio.worker set secret = 'worker-secret'`;
  await sql`insert into studio.staff (email, role) values ('admin@test.example', 'admin'), ('agent@test.example', 'member')`;
  await sql`insert into studio.members (email, client_id, role) select 'agent@test.example', id, 'agent' from studio.clients`;
  const businesses = Object.fromEntries((await sql`select slug, id from studio.businesses`).map((r) => [r.slug, r.id as string]));

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await handle(new Request(`https://api.example/studio${path}`, {
      method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }), deps);
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, data, headers: res.headers };
  };
  const as = (email: string) => (method: string, path: string, body?: unknown) =>
    call(method, `/admin${path}`, body, { authorization: `Bearer ${email}` });
  const admin = as("admin@test.example");

  return {
    sql, deps, state, fetcher, call, admin, agent: as("agent@test.example"), as,
    eib: businesses["eat-in-budget"], visionaries: businesses.visionaries,
    settle: async () => { while (background.length) await background.shift(); },
    async approve(business: string, title: string) {
      const [entry] = await sql`select id, title, content from studio.knowledge_entries where business_id = ${business} and title = ${title}`;
      return admin("POST", `/businesses/${business}/knowledge/${entry.id}/approve`, { title: entry.title, content: entry.content });
    },
    async connect(business: string, phoneNumberId: string, appId = "") {
      const { data } = await admin("POST", `/businesses/${business}/channels`, { provider: "meta", phone_number_id: phoneNumberId, app_id: appId });
      for (const [kind, value] of Object.entries({ access_token: `token-${phoneNumberId}`, app_secret: APP_SECRET, verify_token: "verify-me" })) {
        await admin("PUT", `/businesses/${business}/channels/${data.id}/secret`, { kind, value });
      }
      await admin("PATCH", `/businesses/${business}/channels/${data.id}`, { status: "active" });
      await sql`update studio.channels set checked_at = now() where id = ${data.id}`; // Keeps the hourly check out of other tests.
      return data.id as string;
    },
    async incoming(channel: string, payload: unknown, secret = APP_SECRET) {
      const body = JSON.stringify(payload);
      const signature = await hmacSha256(secret, new TextEncoder().encode(body));
      return call("POST", `/webhook/${channel}`, body, { "x-hub-signature-256": `sha256=${signature}` });
    },
    async chat(business: string, link: object = {}) {
      const { data } = await admin("POST", `/businesses/${business}/links`, { kind: "demo", ...link });
      const origin = { origin: DASHBOARD };
      const { data: started } = await call("POST", "/chat/session", { token: data.token }, origin);
      const auth = { ...origin, authorization: `Bearer ${started.session}` };
      return { link: data, session: started, say: (text: string) => call("POST", "/chat/messages", { text }, auth), read: (after = 0) => call("GET", `/chat/messages?after=${after}`, undefined, auth) };
    },
    async stop() { await deps.db.close(); await sql.end(); },
  };
}

function uuidFor(text: string): string {
  const hex = [...text].map((c) => c.charCodeAt(0).toString(16)).join("").padEnd(32, "0").slice(0, 32);
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export const whatsapp = (phoneNumberId: string, value: object) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId }, ...value } }] }],
});
export const text = (id: string, body: string, from = "923001234567") => ({
  contacts: [{ wa_id: from, profile: { name: "Ali" } }], messages: [{ id, from, type: "text", text: { body } }],
});
