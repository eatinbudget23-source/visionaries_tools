import { z } from "zod";
import { randomToken } from "../crypto.ts";
import { isUniqueViolation, type Tx } from "../db.ts";
import { type Deps, logError } from "../deps.ts";
import { HttpError, json, readJson } from "../http.ts";
import { loadSecrets, recordMessageCost, recordSend } from "../engine/channels.ts";

// The API behind the internal dashboard. Every request needs a signed-in user who is on the
// staff list. Agents work the inbox and leads. Only admins change settings, approve or spend.

interface Staff {
  email: string;
  role: "admin" | "agent";
}

interface Call {
  req: Request;
  deps: Deps;
  staff: Staff;
  /** The business in the path, already checked to be a UUID. */
  business: string;
  id: string;
  query: URLSearchParams;
}

type Handler = (call: Call) => Promise<unknown>;

const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, numbers and underscores");
const url = z.url({ protocol: /^https$/ }).max(500);
const uniqueKeys = (items: { key: string }[]) => new Set(items.map((i) => i.key)).size === items.length;
const businessFields = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,60}$/, "Use lowercase letters, numbers and dashes"),
  description: z.string().max(2000),
  tone: z.string().max(500),
  greeting: z.string().max(500),
  intents: z.array(z.object({ key, description: z.string().min(1).max(300) })).max(20).refine(uniqueKeys, "Keys must be unique"),
  lead_fields: z.array(z.object({ key, label: z.string().min(1).max(120), required: z.boolean() })).max(20).refine(uniqueKeys, "Keys must be unique"),
  links: z.array(z.object({ label: z.string().min(1).max(120), url })).max(20),
  ai_provider: z.enum(["anthropic", "openai"]),
  ai_model: z.string().max(80),
  ai_effort: z.enum(["low", "medium", "high"]),
  monthly_limit_usd: z.number().min(0).max(1000),
});
const newBusiness = businessFields.partial().required({ name: true, slug: true, ai_provider: true, ai_model: true });
const editBusiness = businessFields.partial().extend({ status: z.enum(["active", "inactive"]).optional(), ai_paused: z.boolean().optional() });

const topics = ["general", "ordering", "delivery", "payment", "pricing", "cancellation", "refunds", "registration", "commission", "payouts", "support"] as const;
const newEntry = z.object({
  topic: z.enum(topics),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(4000),
  source: z.string().max(500).default(""),
});
const editEntry = z.object({ ...newEntry.shape, source: z.string().max(500), status: z.enum(["draft", "pending", "archived"]) }).partial();

const newChannel = z.object({
  provider: z.enum(["meta", "dialog360"]),
  phone_number_id: z.string().regex(/^[0-9]{5,30}$/, "Use the numeric phone number ID"),
  display_number: z.string().max(40).default(""),
  app_id: z.string().regex(/^[0-9]*$/).max(40).default(""),
  is_test: z.boolean().default(true),
});
const secret = z.object({
  kind: z.enum(["access_token", "app_secret", "verify_token", "api_key", "webhook_token"]),
  value: z.string().trim().min(8).max(2000),
});

const linkFields = z.object({
  label: z.string().max(120),
  active: z.boolean(),
  expires_at: z.iso.datetime().nullable(),
  daily_message_limit: z.number().int().min(1).max(5000),
  session_message_limit: z.number().int().min(1).max(200),
  allowed_origins: z.array(z.string().regex(/^https?:\/\/[^/\s]+$/, "Use an address such as https://example.com")).max(20),
});
const newLink = linkFields.partial().extend({ kind: z.enum(["demo", "widget"]) });

async function body<T>(call: Call, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await readJson(call.req));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new HttpError(400, `${issue.path.join(".") || "Request"}: ${issue.message}`);
}

const tenant = <T>(call: Call, fn: (tx: Tx) => Promise<T>) => call.deps.db.tenant(call.business, fn);

/** Drops missing fields and wraps lists of objects, so the result can go straight into SQL. */
// deno-lint-ignore no-explicit-any
function columns(tx: Tx, values: Record<string, unknown>): any {
  const json = new Set(["intents", "lead_fields", "links"]);
  const out = Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => [k, json.has(k) ? tx.json(v as never) : v]),
  );
  if (Object.keys(out).length === 0) throw new HttpError(400, "Nothing to change");
  return out;
}

function found<T>(row: T | undefined): T {
  if (!row) throw new HttpError(404, "Not found");
  return row;
}

async function audit(tx: Tx, call: Call, action: string, subject = ""): Promise<void> {
  await tx`insert into studio.audit_log (business_id, actor, action, subject) values (${call.business || null}, ${call.staff.email}, ${action}, ${subject})`;
}

// Overview and businesses -------------------------------------------------------

const overview: Handler = ({ deps }) =>
  deps.db.system(async (tx) => ({
    businesses: await tx`
      select b.id, b.name, b.slug, b.status, b.ai_paused, b.ai_provider, b.ai_model, b.monthly_limit_usd::float8,
        (select count(*)::int from studio.handovers h where h.business_id = b.id and h.status <> 'resolved') as waiting,
        (select count(*)::int from studio.conversations c where c.business_id = b.id and c.last_message_at > now() - interval '7 days') as conversations_7d,
        (select count(*)::int from studio.leads l where l.business_id = b.id and l.status = 'qualified') as qualified_leads,
        (select count(*)::int from studio.knowledge_entries k where k.business_id = b.id and k.status = 'pending') as pending_knowledge,
        (select count(*)::int from studio.knowledge_entries k where k.business_id = b.id and k.status = 'approved') as approved_knowledge,
        (select coalesce(sum(u.cost_usd), 0)::float8 from studio.usage_events u
          where u.business_id = b.id and u.created_at >= date_trunc('month', now())) as spend_usd
      from studio.businesses b order by b.status, b.name`,
    errors: await tx`
      select e.id::int, e.source, e.message, e.created_at, b.name as business from studio.error_log e
      left join studio.businesses b on b.id = e.business_id where e.created_at > now() - interval '7 days' order by e.id desc limit 20`,
    platform: { spend_usd: Number((await tx`select studio.platform_ai_spend() as v`)[0].v), limit_usd: deps.settings.platformLimitUsd },
  }));

const createBusiness: Handler = async (call) => {
  const values = await body(call, newBusiness);
  return call.deps.db.system(async (tx) => {
    const [row] = await tx`insert into studio.businesses ${tx(columns(tx, values))} returning id`;
    await audit(tx, { ...call, business: row.id }, "business.create", values.name);
    return row;
  });
};

const getBusiness: Handler = (call) =>
  tenant(call, async (tx) => found((await tx`select *, monthly_limit_usd::float8 as monthly_limit_usd from studio.businesses`)[0]));

const updateBusiness: Handler = async (call) => {
  const values = await body(call, editBusiness);
  return tenant(call, async (tx) => {
    const row = found((await tx`update studio.businesses set ${tx(columns(tx, values))} returning id`)[0]);
    await audit(tx, call, "business.update", Object.keys(values).join(", "));
    return row;
  });
};

const models: Handler = async ({ deps }) => ({
  models: await deps.db.system((tx) => tx`
    select provider, model, label, input_usd::float8, cached_input_usd::float8, output_usd::float8, verified_on::text, source_url
    from studio.ai_models where active order by output_usd, provider`),
  keys: { anthropic: !!deps.ai("anthropic"), openai: !!deps.ai("openai") },
});

// Knowledge -----------------------------------------------------------------------

/** Approved entries go into every AI request, so their total size is capped. */
const MAX_APPROVED_CHARS = 40_000;

const listKnowledge: Handler = (call) =>
  tenant(call, (tx) => tx`select * from studio.knowledge_entries order by array_position(array['pending', 'draft', 'approved', 'archived'], status), topic, title`);

const createKnowledge: Handler = async (call) => {
  const values = await body(call, newEntry);
  return tenant(call, async (tx) => {
    const [row] = await tx`insert into studio.knowledge_entries ${tx({ ...values, business_id: call.business, created_by: call.staff.email })} returning *`;
    await audit(tx, call, "knowledge.create", values.title);
    return row;
  });
};

const updateKnowledge: Handler = async (call) => {
  const values = await body(call, editEntry);
  return tenant(call, async (tx) => {
    const row = found((await tx`update studio.knowledge_entries set ${tx(columns(tx, values))} where id = ${call.id} returning *`)[0]);
    await audit(tx, call, "knowledge.update", row.title);
    return row;
  });
};

const approveKnowledge: Handler = async (call) => {
  // The approver sends back the text they read, so an edit made in between is never approved unseen.
  const seen = await body(call, z.object({ content: z.string(), title: z.string() }));
  return tenant(call, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${call.business}))`;
    const entry = found((await tx`select title, content from studio.knowledge_entries where id = ${call.id} for update`)[0]);
    if (entry.title !== seen.title || entry.content !== seen.content) throw new HttpError(409, "This entry changed after you opened it. Please read it again.");
    const [{ size }] = await tx`select coalesce(sum(length(title) + length(content)), 0)::int as size
      from studio.knowledge_entries where status = 'approved' and id <> ${call.id}`;
    if (size + entry.title.length + entry.content.length > MAX_APPROVED_CHARS) throw new HttpError(409, "The approved knowledge is full. Archive or shorten an entry first.");
    const [row] = await tx`update studio.knowledge_entries set status = 'approved', approved_by = ${call.staff.email}, approved_at = now()
      where id = ${call.id} returning *`;
    await audit(tx, call, "knowledge.approve", entry.title);
    return row;
  });
};

// Inbox -----------------------------------------------------------------------------

const listConversations: Handler = (call) => {
  const waiting = call.query.get("filter") === "waiting";
  return tenant(call, (tx) => tx`
    select c.id, c.status, c.ai_paused, c.language, c.intent, c.order_number, c.assigned_to, c.last_message_at, c.last_customer_at,
      ct.name, case when ct.kind = 'whatsapp' then ct.external_id else '' end as phone, coalesce(ch.provider, l.kind) as source,
      h.reason, h.details,
      (select left(m.body, 140) from studio.messages m where m.conversation_id = c.id order by m.seq desc limit 1) as preview
    from studio.conversations c join studio.contacts ct on ct.id = c.contact_id
    left join studio.channels ch on ch.id = c.channel_id left join studio.web_links l on l.id = c.web_link_id
    left join studio.handovers h on h.conversation_id = c.id and h.status <> 'resolved'
    where (not ${waiting} or c.status in ('waiting', 'human'))
      and exists (select 1 from studio.messages m where m.conversation_id = c.id)
    order by (c.status = 'waiting') desc, c.last_message_at desc limit 100`);
};

const getConversation: Handler = (call) =>
  tenant(call, async (tx) => ({
    conversation: found((await tx`
      select c.id, c.status, c.ai_paused, c.language, c.intent, c.order_number, c.summary, c.assigned_to, c.last_customer_at,
        ct.name, case when ct.kind = 'whatsapp' then ct.external_id else '' end as phone, coalesce(ch.provider, l.kind) as source
      from studio.conversations c join studio.contacts ct on ct.id = c.contact_id
      left join studio.channels ch on ch.id = c.channel_id left join studio.web_links l on l.id = c.web_link_id
      where c.id = ${call.id}`)[0]),
    messages: await tx`
      select * from (select id, seq::int as seq, direction, author, staff_email, body, status, error, created_at,
        array(select k.title from studio.knowledge_entries k where k.id = any(m.knowledge_ids)) as knowledge
      from studio.messages m where conversation_id = ${call.id} order by seq desc limit 200) x order by seq`,
    handovers: await tx`select reason, details, order_number, status, handled_by, created_at, resolved_at
      from studio.handovers where conversation_id = ${call.id} order by created_at desc limit 20`,
  }));

const takeOver: Handler = (call) =>
  tenant(call, async (tx) => {
    found((await tx`update studio.conversations set ai_paused = true, status = 'human', assigned_to = ${call.staff.email} where id = ${call.id} returning id`)[0]);
    await tx`update studio.handovers set status = 'taken', handled_by = ${call.staff.email} where conversation_id = ${call.id} and status = 'open'`;
    await audit(tx, call, "conversation.take_over", call.id);
    return { ok: true };
  });

/** Gives the conversation back to the AI, or closes it. */
const release = (status: "open" | "closed"): Handler => (call) =>
  tenant(call, async (tx) => {
    found((await tx`update studio.conversations set ai_paused = false, status = ${status}, assigned_to = null where id = ${call.id} returning id`)[0]);
    await tx`update studio.handovers set status = 'resolved', resolved_at = now(), handled_by = coalesce(handled_by, ${call.staff.email})
      where conversation_id = ${call.id} and status <> 'resolved'`;
    // Staff dealt with these, so the AI must not answer them later.
    await tx`update studio.messages set answered = true where conversation_id = ${call.id} and direction = 'in' and not answered`;
    await audit(tx, call, `conversation.${status === "open" ? "resume_ai" : "close"}`, call.id);
    return { ok: true };
  });

const staffReply: Handler = async (call) => {
  const { text } = await body(call, z.object({ text: z.string().trim().min(1).max(4000) }));
  const { row: target, messageId, secrets } = await tenant(call, async (tx) => {
    const row = found((await tx`
      select c.id, c.channel_id, ch.provider, ch.phone_number_id, ct.external_id as recipient,
        c.last_customer_at > now() - interval '24 hours' as window_open
      from studio.conversations c join studio.contacts ct on ct.id = c.contact_id
      left join studio.channels ch on ch.id = c.channel_id where c.id = ${call.id} for update of c`)[0]);
    if (row.channel_id && !row.window_open) {
      throw new HttpError(409, "WhatsApp only allows free replies within 24 hours of the customer's last message.");
    }
    await tx`update studio.conversations set ai_paused = true, status = 'human', assigned_to = ${call.staff.email}, last_message_at = now() where id = ${call.id}`;
    await tx`update studio.handovers set status = 'taken', handled_by = ${call.staff.email} where conversation_id = ${call.id} and status = 'open'`;
    await tx`update studio.messages set answered = true where conversation_id = ${call.id} and direction = 'in' and not answered`;
    const [message] = await tx`
      insert into studio.messages (business_id, conversation_id, direction, author, staff_email, body, status)
      values (${call.business}, ${call.id}, 'out', 'staff', ${call.staff.email}, ${text}, ${row.channel_id ? "sending" : "sent"}) returning id`;
    const secrets = row.channel_id ? await loadSecrets(tx, row.channel_id, call.deps.messaging[row.provider]) : {};
    return { row, messageId: message.id as string, secrets };
  });
  if (!target.channel_id) return { status: "sent" };

  const sent = await call.deps.messaging[target.provider].sendText({ phoneNumberId: target.phone_number_id }, target.recipient, text, secrets);
  // Staff see the failure and decide themselves, so nothing is retried here.
  const result = !sent.ok && sent.outcome === "retry" ? { ...sent, outcome: "rejected" as const } : sent;
  await tenant(call, async (tx) => {
    await recordSend(tx, messageId, result);
    if (result.ok) await recordMessageCost(tx, call.business, call.id, target.channel_id, target.provider);
  });
  if (!result.ok) throw new HttpError(502, result.outcome === "unknown" ? "WhatsApp did not confirm the message. It may have been sent." : `WhatsApp refused the message: ${result.error}`);
  return { status: "sent" };
};

// Leads -------------------------------------------------------------------------------

const listLeads: Handler = (call) =>
  tenant(call, (tx) => tx`select id, conversation_id, kind, data, status, created_at, updated_at from studio.leads order by created_at desc limit 500`);

const updateLead: Handler = async (call) => {
  const { status } = await body(call, z.object({ status: z.enum(["collecting", "qualified", "contacted", "closed"]) }));
  return tenant(call, async (tx) => found((await tx`update studio.leads set status = ${status} where id = ${call.id} returning id, status`)[0]));
};

// Integrations --------------------------------------------------------------------------

const listChannels: Handler = async (call) => {
  const rows = await tenant(call, (tx) => tx`
    select c.*, array(select s.kind from studio.channel_secrets s where s.channel_id = c.id order by s.kind) as secrets_set from studio.channels c order by created_at`);
  return rows.map((row) => ({ ...row, secrets_needed: call.deps.messaging[row.provider].requiredSecrets }));
};

const createChannel: Handler = async (call) => {
  const values = await body(call, newChannel);
  return tenant(call, async (tx) => {
    const [row] = await tx`insert into studio.channels ${tx({ ...values, business_id: call.business })} returning id`;
    await audit(tx, call, "channel.create", `${values.provider} ${values.phone_number_id}`);
    return row;
  });
};

const updateChannel: Handler = async (call) => {
  const { status } = await body(call, z.object({ status: z.enum(["active", "inactive"]) }));
  return tenant(call, async (tx) => {
    const channel = found((await tx`select provider from studio.channels where id = ${call.id}`)[0]);
    if (status === "active") {
      const needed = call.deps.messaging[channel.provider].requiredSecrets;
      const set = (await tx`select kind from studio.channel_secrets where channel_id = ${call.id}`).map((r) => r.kind);
      const missing = needed.filter((kind) => !set.includes(kind));
      if (missing.length) throw new HttpError(409, `Add these first: ${missing.join(", ").replaceAll("_", " ")}`);
    }
    await tx`update studio.channels set status = ${status} where id = ${call.id}`;
    await audit(tx, call, `channel.${status}`, call.id);
    return { ok: true };
  });
};

const setSecret: Handler = async (call) => {
  const { kind, value } = await body(call, secret);
  return tenant(call, async (tx) => {
    const channel = found((await tx`select provider from studio.channels where id = ${call.id}`)[0]);
    if (!call.deps.messaging[channel.provider].requiredSecrets.includes(kind)) throw new HttpError(400, "This provider does not use that credential");
    await tx`select studio.set_channel_secret(${call.id}, ${kind}, ${value})`;
    await audit(tx, call, "channel.set_secret", kind); // The value itself is never logged or returned.
    return { ok: true };
  });
};

// Demo links and widget --------------------------------------------------------------------

const listLinks: Handler = (call) =>
  tenant(call, (tx) => tx`
    select l.*, (select count(*)::int from studio.messages m join studio.conversations c on c.id = m.conversation_id
      where c.web_link_id = l.id and m.direction = 'in' and m.created_at > now() - interval '24 hours') as messages_24h
    from studio.web_links l order by created_at desc`);

const createLink: Handler = async (call) => {
  const values = await body(call, newLink);
  return tenant(call, async (tx) => {
    const [row] = await tx`insert into studio.web_links ${tx({ ...columns(tx, values), business_id: call.business, token: randomToken() })} returning *`;
    await audit(tx, call, "link.create", `${values.kind} ${values.label ?? ""}`);
    return row;
  });
};

const updateLink: Handler = async (call) => {
  const values = await body(call, linkFields.partial());
  return tenant(call, async (tx) => {
    const row = found((await tx`update studio.web_links set ${tx(columns(tx, values))} where id = ${call.id} returning *`)[0]);
    await audit(tx, call, "link.update", Object.keys(values).join(", "));
    return row;
  });
};

// Usage ----------------------------------------------------------------------------------------

const usage: Handler = (call) =>
  tenant(call, async (tx) => ({
    months: await tx`
      select to_char(date_trunc('month', created_at), 'YYYY-MM') as month, kind, provider, model, count(*)::int as events,
        sum(input_tokens + cached_input_tokens + cache_write_tokens)::int as input_tokens, sum(output_tokens)::int as output_tokens, sum(cost_usd)::float8 as cost_usd
      from studio.usage_events where created_at >= date_trunc('month', now()) - interval '5 months' group by 1, 2, 3, 4 order by 1 desc, cost_usd desc`,
    days: await tx`
      select d::date::text as day, coalesce(sum(u.cost_usd), 0)::float8 as cost_usd
      from generate_series(current_date - 29, current_date, interval '1 day') d
      left join studio.usage_events u on u.created_at >= d and u.created_at < d + interval '1 day' group by d order by d`,
    rates: await tx`select provider, usd_per_reply::float8, free_per_month, verified_on::text, source_url, note from studio.messaging_rates order by provider`,
  }));

// Routing ----------------------------------------------------------------------------------------

const B = "/businesses/:business";
const ROUTES: [method: string, path: string, role: Staff["role"], handler: Handler][] = [
  ["GET", "/me", "agent", async ({ staff }) => staff],
  ["GET", "/overview", "agent", overview],
  ["GET", "/models", "agent", models],
  ["POST", "/businesses", "admin", createBusiness],
  ["GET", B, "agent", getBusiness],
  ["PATCH", B, "admin", updateBusiness],
  ["GET", `${B}/knowledge`, "agent", listKnowledge],
  ["POST", `${B}/knowledge`, "agent", createKnowledge],
  ["PATCH", `${B}/knowledge/:id`, "admin", updateKnowledge],
  ["POST", `${B}/knowledge/:id/approve`, "admin", approveKnowledge],
  ["GET", `${B}/conversations`, "agent", listConversations],
  ["GET", `${B}/conversations/:id`, "agent", getConversation],
  ["POST", `${B}/conversations/:id/take-over`, "agent", takeOver],
  ["POST", `${B}/conversations/:id/resume`, "agent", release("open")],
  ["POST", `${B}/conversations/:id/close`, "agent", release("closed")],
  ["POST", `${B}/conversations/:id/reply`, "agent", staffReply],
  ["GET", `${B}/leads`, "agent", listLeads],
  ["PATCH", `${B}/leads/:id`, "agent", updateLead],
  ["GET", `${B}/channels`, "admin", listChannels],
  ["POST", `${B}/channels`, "admin", createChannel],
  ["PATCH", `${B}/channels/:id`, "admin", updateChannel],
  ["PUT", `${B}/channels/:id/secret`, "admin", setSecret],
  ["GET", `${B}/links`, "agent", listLinks],
  ["POST", `${B}/links`, "admin", createLink],
  ["PATCH", `${B}/links/:id`, "admin", updateLink],
  ["GET", `${B}/usage`, "agent", usage],
];
const UUID = "([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})";
const COMPILED = ROUTES.map(([method, path, role, handler]) => {
  const names = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]);
  return { method, role, handler, names, pattern: new RegExp(`^${path.replace(/:\w+/g, UUID)}$`) };
});

async function signIn(req: Request, deps: Deps): Promise<Staff> {
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const user = token ? await deps.verifyUser(token) : null;
  if (!user) throw new HttpError(401, "Please sign in");
  const staff = await deps.db.system(async (tx) => (await tx<Staff[]>`
    update studio.staff set user_id = ${user.id} where email = ${user.email.toLowerCase()} and active
      and (user_id is null or user_id = ${user.id}) returning email, role`)[0]);
  if (!staff) throw new HttpError(403, "This account is not on the staff list");
  return staff;
}

export async function admin(req: Request, deps: Deps, path: string): Promise<Response> {
  const headers = {
    "access-control-allow-origin": deps.settings.dashboardOrigin,
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, OPTIONS",
    "access-control-max-age": "600",
  };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  try {
    const staff = await signIn(req, deps);
    for (const route of COMPILED) {
      const match = route.method === req.method && route.pattern.exec(path);
      if (!match) continue;
      if (route.role === "admin" && staff.role !== "admin") throw new HttpError(403, "Only an admin can do this");
      const params = Object.fromEntries(route.names.map((name, i) => [name, match[i + 1]]));
      const call: Call = { req, deps, staff, business: params.business ?? "", id: params.id ?? "", query: new URL(req.url).searchParams };
      return json(await route.handler(call), 200, headers);
    }
    throw new HttpError(404, "Not found");
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status, headers);
    if (isUniqueViolation(error)) return json({ error: "That name or number is already in use" }, 409, headers);
    if ((error as { code?: string }).code === "23503") return json({ error: "That option is not available" }, 400, headers);
    await logError(deps.db, null, "admin", error);
    return json({ error: "Something went wrong. It has been logged." }, 500, headers);
  }
}
