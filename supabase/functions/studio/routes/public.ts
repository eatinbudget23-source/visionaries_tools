import { z } from "zod";
import { randomToken, sha256 } from "../crypto.ts";
import type { Tx } from "../db.ts";
import { type Deps, logError } from "../deps.ts";
import { HttpError, json, readJson } from "../http.ts";
import { alertTeam } from "../engine/alerts.ts";
import { claimJob, enqueueReply } from "../engine/jobs.ts";
import { runJob } from "../engine/reply.ts";

// The browser chat behind demo links and the website widget. It needs no sign-in, so every
// request is limited by address, by session and by link, and a session sees only itself.

interface Link {
  id: string;
  business_id: string;
  kind: "demo" | "widget";
  daily_message_limit: number;
  session_message_limit: number;
  allowed_origins: string[];
}

const startBody = z.object({ token: z.string().min(20).max(100) });
const messageBody = z.object({ text: z.string().trim().min(1).max(1000) });

export async function publicChat(req: Request, deps: Deps, path: string): Promise<Response> {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  try {
    const res = await route(req, deps, path, origin);
    for (const [key, value] of Object.entries(cors(origin))) res.headers.set(key, value);
    return res;
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status, cors(origin));
    throw error;
  }
}

// Any site may read the response, because access depends on the link and session, not on cookies.
const cors = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin || "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "600",
  vary: "Origin",
});

async function route(req: Request, deps: Deps, path: string, origin: string): Promise<Response> {
  if (req.method === "POST" && path === "/session") return start(req, deps, origin);
  if (req.method === "GET" && path === "/status") return status(req, deps, origin);
  if (req.method === "POST" && path === "/messages") return send(req, deps, origin);
  if (req.method === "GET" && path === "/messages") return list(req, deps, origin);
  throw new HttpError(404, "Not found");
}

const LINK_OK = "l.active and (l.expires_at is null or l.expires_at > now()) and b.status = 'active'";

function checkOrigin(link: Link, origin: string, deps: Deps): void {
  if (deps.settings.dashboardOrigins.includes(origin)) return;
  if (link.kind === "demo" || !link.allowed_origins.includes(origin)) throw new HttpError(403, "This chat is not enabled for this website");
}

async function limit(tx: Tx, key: string, seconds: number, max: number, message: string): Promise<void> {
  const [row] = await tx<{ ok: boolean }[]>`select studio.hit(${key}, ${seconds}, ${max}) as ok`;
  if (!row.ok) throw new HttpError(429, message);
}

async function addressKey(req: Request): Promise<string> {
  // Only a hash is stored. A caller can fake this header, so the per-link limit is the real ceiling.
  const address = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  return (await sha256(address)).slice(0, 24);
}

type NamedLink = Link & { name: string; greeting: string };

async function findLink(deps: Deps, token: string, origin: string): Promise<NamedLink> {
  const link = await deps.db.system(async (tx) => (await tx<NamedLink[]>`
    select l.*, b.name, b.greeting from studio.web_links l join studio.businesses b on b.id = l.business_id
    where l.token = ${token} and ${tx.unsafe(LINK_OK)}`)[0]);
  if (!link) throw new HttpError(404, "This chat link is not available");
  checkOrigin(link, origin, deps);
  return link;
}

/** Lets a website plugin check its connection key without starting a chat. */
async function status(req: Request, deps: Deps, origin: string): Promise<Response> {
  await count(deps, `status:${await addressKey(req)}`, 3600, 120, "Too many checks. Please try again later.");
  const link = await findLink(deps, new URL(req.url).searchParams.get("token") ?? "", origin);
  return json({ connected: true, name: link.name });
}

async function start(req: Request, deps: Deps, origin: string): Promise<Response> {
  const body = startBody.safeParse(await readJson(req, 2000));
  if (!body.success) throw new HttpError(404, "This chat link is not available");
  const address = await addressKey(req);
  // Counted in its own transaction, so a refused request still counts.
  await count(deps, `start:${address}`, 3600, 20, "Too many new chats. Please try again later.");
  const link = await findLink(deps, body.data.token, origin);
  // The address can be faked, so the link itself also has a ceiling on new chats.
  await count(deps, `start-link:${link.id}`, 86400, link.daily_message_limit, "This chat has reached today's limit. Please try again tomorrow.");

  const session = randomToken(32);
  const hash = await sha256(session);
  await deps.db.tenant(link.business_id, async (tx) => {
    const [contact] = await tx`insert into studio.contacts (business_id, kind, external_id, name)
      values (${link.business_id}, 'web', ${hash.slice(0, 32)}, ${link.kind === "demo" ? "Demo visitor" : "Website visitor"}) returning id`;
    await tx`insert into studio.conversations (business_id, contact_id, web_link_id, session_hash)
      values (${link.business_id}, ${contact.id}, ${link.id}, ${hash})`;
  });
  return json({ session, name: link.name, greeting: link.greeting });
}

async function count(deps: Deps, key: string, seconds: number, max: number, message: string): Promise<void> {
  const ok = await deps.db.system(async (tx) => (await tx<{ ok: boolean }[]>`select studio.hit(${key}, ${seconds}, ${max}) as ok`)[0].ok);
  if (!ok) throw new HttpError(429, message);
}

type Session = Link & { conversation_id: string };

async function session(req: Request, deps: Deps, origin: string): Promise<Session> {
  const token = /^Bearer (.{20,100})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) throw new HttpError(401, "Please start a new chat");
  const hash = await sha256(token);
  const found = await deps.db.system(async (tx) => (await tx<Session[]>`
    select l.*, c.id as conversation_id from studio.conversations c
    join studio.web_links l on l.id = c.web_link_id join studio.businesses b on b.id = c.business_id
    where c.session_hash = ${hash} and ${tx.unsafe(LINK_OK)}`)[0]);
  if (!found) throw new HttpError(401, "Please start a new chat");
  checkOrigin(found, origin, deps);
  return found;
}

async function send(req: Request, deps: Deps, origin: string): Promise<Response> {
  const chat = await session(req, deps, origin);
  const body = messageBody.safeParse(await readJson(req, 8000));
  if (!body.success) throw new HttpError(400, "Messages must be between 1 and 1,000 characters");
  await count(deps, `chat:${chat.conversation_id}`, 60, 10, "You are sending messages too quickly. Please wait a moment.");
  await count(deps, `address:${await addressKey(req)}`, 3600, 120, "Too many messages. Please try again later.");

  const waiting = await deps.db.tenant(chat.business_id, async (tx) => {
    const [conversation] = await tx<{ ai_paused: boolean; sent: number }[]>`
      select ai_paused, (select count(*)::int from studio.messages m where m.conversation_id = c.id and m.direction = 'in') as sent
      from studio.conversations c where id = ${chat.conversation_id} for update`;
    if (conversation.sent >= chat.session_message_limit) throw new HttpError(429, "This chat has reached its message limit.");
    await limit(tx, `link:${chat.id}`, 86400, chat.daily_message_limit, "This chat has reached today's limit. Please try again tomorrow.");
    await tx`insert into studio.messages (business_id, conversation_id, direction, author, body)
      values (${chat.business_id}, ${chat.conversation_id}, 'in', 'customer', ${body.data.text})`;
    await tx`update studio.conversations set last_customer_at = now(), last_message_at = now(),
      status = case when status = 'closed' then 'open' else status end where id = ${chat.conversation_id}`;
    const [business] = await tx<{ ai_paused: boolean }[]>`select ai_paused from studio.businesses`;
    if (conversation.ai_paused || business.ai_paused) return true;
    await enqueueReply(tx, chat.business_id, chat.conversation_id, 0);
    return false;
  });

  if (!waiting) {
    const job = await claimJob(deps.db, chat.conversation_id);
    if (job) await runJob(deps, job);
    deps.background(alertTeam(deps).catch((error) => logError(deps.db, chat.business_id, "alert", error)));
  }
  return list(req, deps, origin);
}

async function list(req: Request, deps: Deps, origin: string): Promise<Response> {
  const chat = await session(req, deps, origin);
  const after = Math.max(0, Math.trunc(Number(new URL(req.url).searchParams.get("after"))) || 0);
  return deps.db.tenant(chat.business_id, async (tx) => {
    const messages = await tx`
      select seq::int as seq, case author when 'customer' then 'customer' when 'staff' then 'staff' else 'assistant' end as author, body, created_at
      from studio.messages where conversation_id = ${chat.conversation_id} and seq > ${after} order by seq limit 100`;
    const [conversation] = await tx`select ai_paused from studio.conversations where id = ${chat.conversation_id}`;
    return json({ messages, with_team: conversation.ai_paused });
  });
}
