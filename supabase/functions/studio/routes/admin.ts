import { z } from "zod";
import { randomToken } from "../crypto.ts";
import { isUniqueViolation, type Tx } from "../db.ts";
import { type Deps, logError } from "../deps.ts";
import { HttpError, json, readJson } from "../http.ts";
import { type ChannelRow, accountOf, checkChannel, healthState } from "../engine/health.ts";
import { STARTER_FACTS, TEMPLATES } from "../engine/templates.ts";
import { ticketName } from "../engine/tickets.ts";
import { loadSecrets, recordMessageCost, recordSend } from "../engine/channels.ts";
import { enqueueReply } from "../engine/jobs.ts";
import { drainJobs } from "../engine/reply.ts";
import type { SendResult } from "../messaging/types.ts";

// The API behind the internal dashboard. Every request needs a signed-in user who is on the
// staff list. Platform admins see everything. Members see only the clients they were added to:
// an agent works the inbox and leads, a manager also changes the client's own settings.

interface Staff {
  email: string;
  role: "admin" | "member";
}
type Level = "agent" | "manager" | "admin";
const RANK: Record<Level, number> = { agent: 1, manager: 2, admin: 3 };

interface Call {
  req: Request;
  deps: Deps;
  staff: Staff;
  /** What this person may do for the business in the path. */
  level: Level;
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
  retention_days: z.number().int().min(7).max(3650),
  resume_after_minutes: z.number().int().min(5).max(10080).nullable(),
  alert_emails: z.array(z.email().max(200)).max(10),
});
const newBusiness = businessFields.partial().required({ name: true, slug: true, ai_provider: true, ai_model: true }).extend({ client_id: z.uuid() });
const editBusiness = businessFields.partial().extend({ status: z.enum(["active", "inactive"]).optional(), ai_paused: z.boolean().optional() });
/** What a client's own manager may change. Model, limits and activation stay with the platform. */
const MANAGER_FIELDS = ["name", "description", "tone", "greeting", "intents", "lead_fields", "links", "retention_days", "resume_after_minutes", "alert_emails", "ai_paused"];

const email = z.email().max(200).transform((v) => v.toLowerCase());
const memberFields = z.object({ email, role: z.enum(["manager", "agent"]).nullable() });
const clientFields = z.object({ name: z.string().trim().min(1).max(120), plan_id: z.string().max(40), status: z.enum(["active", "inactive"]) });
const planFields = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, "Use lowercase letters, numbers and dashes"),
  name: z.string().trim().min(1).max(80),
  max_agents: z.number().int().min(1).max(1000),
  monthly_replies: z.number().int().min(0).max(10_000_000),
  price: z.string().max(80).default(""),
});

const topics = ["general", "ordering", "delivery", "payment", "pricing", "cancellation", "refunds", "registration", "commission", "payouts", "support",
  "products", "services", "appointments", "hours", "policies"] as const;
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
  waba_id: z.string().regex(/^[0-9]*$/, "Use the numeric account ID").max(40).default(""),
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

const overview: Handler = ({ deps, staff }) =>
  deps.db.system(async (tx) => ({
    businesses: await tx`
      select b.id, b.name, b.slug, c.name as client, b.client_id, ${staff.role === "admin" ? tx`'admin'` : tx`(select m.role from studio.members m where m.client_id = b.client_id and m.email = ${staff.email})`} as level, b.status, b.ai_paused, b.ai_provider, b.ai_model, b.monthly_limit_usd::float8,
        (select count(distinct h.conversation_id)::int from studio.handovers h where h.business_id = b.id and h.status <> 'resolved') as waiting,
        (select count(*)::int from studio.handovers h where h.business_id = b.id and h.status <> 'resolved') as open_requests,
        (select count(*)::int from studio.channels c where c.business_id = b.id and c.status = 'active' and ${healthState(tx)} in ('warning', 'error')) as whatsapp_problems,
        (select count(*)::int from studio.conversations c where c.business_id = b.id and c.last_message_at > now() - interval '7 days') as conversations_7d,
        (select count(*)::int from studio.leads l where l.business_id = b.id and l.status = 'qualified') as qualified_leads,
        (select count(*)::int from studio.knowledge_entries k where k.business_id = b.id and k.status = 'pending') as pending_knowledge,
        (select count(*)::int from studio.knowledge_entries k where k.business_id = b.id and k.status = 'approved') as approved_knowledge,
        (select coalesce(sum(u.cost_usd), 0)::float8 from studio.usage_events u
          where u.business_id = b.id and u.created_at >= date_trunc('month', now())) as spend_usd
      from studio.businesses b join studio.clients c on c.id = b.client_id
      where ${staff.role === "admin"} or exists (select 1 from studio.members m where m.client_id = b.client_id and m.email = ${staff.email})
      order by b.status, c.name, b.name`,
    platform: staff.role === "admin"
      ? { spend_usd: Number((await tx`select studio.platform_ai_spend() as v`)[0].v), limit_usd: deps.settings.platformLimitUsd }
      : null,
  }));

/** Health, errors and the activity log for the whole platform. */
const system: Handler = ({ deps }) =>
  deps.db.system(async (tx) => ({
    checks: {
      ai_keys: { anthropic: !!deps.ai("anthropic"), openai: !!deps.ai("openai") },
      email_alerts: !!deps.sendEmail,
      whatsapp_production: deps.settings.whatsappProduction,
      ...(await tx`select
        (select count(*)::int from studio.jobs where status = 'queued' and run_after < now() - interval '5 minutes') as late_replies,
        (select count(*)::int from studio.jobs where status = 'failed' and updated_at > now() - interval '24 hours') as failed_replies,
        (select count(*)::int from studio.messages where status in ('failed', 'unconfirmed') and created_at > now() - interval '24 hours') as undelivered,
        (select count(*)::int from studio.channels where status = 'active') as active_channels,
        (select count(*)::int from studio.channels c where status = 'active' and ${healthState(tx)} in ('warning', 'error')) as channel_problems`)[0],
    },
    errors: await tx`
      select e.id::int, e.source, e.message, e.created_at, b.name as business from studio.error_log e
      left join studio.businesses b on b.id = e.business_id where e.created_at > now() - interval '7 days' order by e.id desc limit 50`,
    activity: await tx`
      select a.id::int, a.actor, a.action, a.subject, a.created_at, b.name as business from studio.audit_log a
      left join studio.businesses b on b.id = a.business_id order by a.id desc limit 100`,
  }));

// Clients, plans and people ----------------------------------------------------

const listClients: Handler = ({ deps }) =>
  deps.db.system(async (tx) => ({
    clients: await tx`
      select c.id, c.name, c.plan_id, c.status, c.created_at,
        (select count(*)::int from studio.businesses b where b.client_id = c.id) as agents,
        (select count(*)::int from studio.messages m join studio.businesses b on b.id = m.business_id
          where b.client_id = c.id and m.author = 'ai' and m.created_at >= date_trunc('month', now())) as replies,
        (select coalesce(json_agg(json_build_object('email', m.email, 'role', m.role) order by m.email), '[]')
          from studio.members m where m.client_id = c.id) as people
      from studio.clients c order by c.status, c.name`,
    plans: await tx`select id, name, max_agents, monthly_replies, price from studio.plans order by monthly_replies, name`,
  }));

const createClient: Handler = async (call) => {
  const values = await body(call, clientFields.pick({ name: true, plan_id: true }));
  return call.deps.db.system(async (tx) => {
    const [row] = await tx`insert into studio.clients ${tx(values)} returning id`;
    await audit(tx, call, "client.create", values.name);
    return row;
  });
};

const updateClient: Handler = async (call) => {
  const values = await body(call, clientFields.partial());
  return call.deps.db.system(async (tx) => {
    const row = found((await tx`update studio.clients set ${tx(columns(tx, values))} where id = ${call.id} returning id, name`)[0]);
    // Switching a client off stops all its agents. Switching it on leaves each agent for you to activate.
    if (values.status === "inactive") await tx`update studio.businesses set status = 'inactive' where client_id = ${call.id}`;
    await audit(tx, call, "client.update", `${row.name}: ${Object.keys(values).join(", ")}`);
    return row;
  });
};

const savePlan: Handler = async (call) => {
  const values = await body(call, planFields);
  return call.deps.db.system(async (tx) => {
    const [row] = await tx`insert into studio.plans ${tx(values)}
      on conflict (id) do update set ${tx(values, "name", "max_agents", "monthly_replies", "price")} returning *`;
    await audit(tx, call, "plan.save", values.name);
    return row;
  });
};

/** Adds, changes or removes a person. A first password is returned once, only for a new sign-in. */
async function setMember(call: Call, clientId: string, given?: z.infer<typeof memberFields>): Promise<{ password: string | null }> {
  const person = given ?? (await body(call, memberFields));
  const manager = call.level !== "admin";
  await call.deps.db.system(async (tx) => {
    const [current] = await tx`select role from studio.members where client_id = ${clientId} and email = ${person.email}`;
    if (manager && (person.role === "manager" || current?.role === "manager")) throw new HttpError(403, "Only the platform admin can add or remove managers");
    if ((await tx`select 1 from studio.staff where email = ${person.email} and role = 'admin'`).length) throw new HttpError(409, "This person is a platform admin and already sees everything");
    if (!person.role) {
      found(current);
      await tx`delete from studio.members where client_id = ${clientId} and email = ${person.email}`;
    } else {
      await tx`insert into studio.staff (email) values (${person.email}) on conflict do nothing`;
      await tx`insert into studio.members (email, client_id, role) values (${person.email}, ${clientId}, ${person.role})
        on conflict (email, client_id) do update set role = excluded.role`;
    }
    await audit(tx, call, person.role ? "person.set" : "person.remove", `${person.email} ${person.role ?? ""}`.trim());
  });
  return { password: person.role ? await call.deps.createLogin(person.email) : null };
}

const clientOf = async (call: Call) =>
  (await tenant(call, (tx) => tx<{ client_id: string }[]>`select client_id from studio.businesses`))[0].client_id;

const listTeam: Handler = async (call) => {
  const client = await clientOf(call);
  return call.deps.db.system((tx) => tx`select email, role, created_at from studio.members where client_id = ${client} order by role desc, email`);
};

const createBusiness: Handler = async (call) => {
  const values = await body(call, newBusiness);
  return call.deps.db.system(async (tx) => {
    const plan = found((await tx`select c.status, p.name, p.max_agents, (select count(*)::int from studio.businesses b where b.client_id = c.id) as used
      from studio.clients c join studio.plans p on p.id = c.plan_id where c.id = ${values.client_id} for update of c`)[0]);
    if (plan.status !== "active") throw new HttpError(409, "This client is inactive");
    if (plan.used >= plan.max_agents) throw new HttpError(409, `The ${plan.name} plan allows ${plan.max_agents} agents`);
    const [row] = await tx`insert into studio.businesses ${tx(columns(tx, values))} returning id`;
    await audit(tx, { ...call, business: row.id }, "business.create", values.name);
    return row;
  });
};

const setupFields = z.object({
  client_id: z.uuid().nullable().default(null),
  client_name: z.string().trim().max(120).default(""),
  plan_id: z.string().max(40).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(""),
  greeting: z.string().trim().max(500).default(""),
  template: z.enum(Object.keys(TEMPLATES) as [keyof typeof TEMPLATES]),
  website: url.or(z.literal("")).default(""),
  facts: z.partialRecord(z.enum(Object.keys(STARTER_FACTS) as [keyof typeof STARTER_FACTS]), z.string().trim().max(4000)).default({}),
  manager_email: email.or(z.literal("")).default(""),
}).refine((v) => v.client_id || v.client_name, { message: "Choose a client or name a new one", path: ["client_name"] });

/** Sets up a client in one step: the client, its agent, first facts for approval, a private demo link and the manager's sign-in. */
const setUpClient: Handler = async (call) => {
  const v = await body(call, setupFields);
  const { label: _, ...template } = TEMPLATES[v.template];
  const created = await call.deps.db.system(async (tx) => {
    const client = v.client_id ?? (await tx`insert into studio.clients ${tx({ name: v.client_name, ...(v.plan_id ? { plan_id: v.plan_id } : {}) })} returning id`)[0].id;
    const plan = found((await tx`select c.status, p.name, p.max_agents, (select count(*)::int from studio.businesses b where b.client_id = c.id) as used
      from studio.clients c join studio.plans p on p.id = c.plan_id where c.id = ${client} for update of c`)[0]);
    if (plan.status !== "active") throw new HttpError(409, "This client is inactive");
    if (plan.used >= plan.max_agents) throw new HttpError(409, `The ${plan.name} plan allows ${plan.max_agents} agents`);
    // The most economical model with a saved key. It can be changed under Agent settings.
    const models = await tx`select provider, model from studio.ai_models where active order by output_usd, provider desc`;
    const model = models.find((m) => call.deps.ai(m.provider)) ?? models[0];
    const slug = `${v.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 45) || "agent"}-${randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, "0").slice(0, 6)}`;
    const [business] = await tx`insert into studio.businesses ${tx(columns(tx, {
      client_id: client, name: v.name, slug, description: v.description, greeting: v.greeting || "Hello! How can I help you today?", ...template,
      links: v.website ? [{ label: "Website", url: v.website }] : [], ai_provider: model.provider, ai_model: model.model,
    }))} returning id`;
    for (const [key, content] of Object.entries(v.facts)) {
      const { topic, title } = STARTER_FACTS[key as keyof typeof STARTER_FACTS];
      if (content) await tx`insert into studio.knowledge_entries ${tx({ business_id: business.id, topic, title, content, source: "Client setup form", status: "pending", created_by: call.staff.email })}`;
    }
    const [link] = await tx`insert into studio.web_links ${tx({ business_id: business.id, kind: "demo", label: "Test chat", token: randomToken() })} returning token`;
    await audit(tx, { ...call, business: business.id }, "client.set_up", v.client_name || v.name);
    return { business: business.id as string, client: client as string, demo_token: link.token as string };
  });
  // The client exists by now, so a problem with the sign-in must not look like a failed setup.
  let password: string | null = null, problem = "";
  if (v.manager_email) {
    try {
      ({ password } = await setMember(call, created.client, { email: v.manager_email, role: "manager" }));
    } catch (error) {
      problem = error instanceof HttpError ? error.message : "The manager's sign-in could not be created. Add them on the Team page.";
      if (!(error instanceof HttpError)) await logError(call.deps.db, created.business, "setup", error);
    }
  }
  return { ...created, password, problem };
};

const setupOptions: Handler = async () => ({
  templates: Object.entries(TEMPLATES).map(([key, t]) => ({ key, label: t.label })),
  facts: Object.entries(STARTER_FACTS).map(([key, f]) => ({ key, title: f.title })),
});

/** What is still missing before this agent can serve customers. */
const setupProgress: Handler = (call) =>
  tenant(call, async (tx) => {
    const [row] = await tx`
      select b.status, b.ai_provider, b.description <> '' as described, b.resume_after_minutes, cardinality(b.alert_emails) as alert_emails,
        (select count(*)::int from studio.knowledge_entries where status = 'approved') as approved,
        (select count(*)::int from studio.knowledge_entries where status in ('pending', 'draft')) as pending,
        exists (select 1 from studio.messages where author = 'ai') as tested,
        (select token from studio.web_links where kind = 'demo' and active and (expires_at is null or expires_at > now()) order by created_at limit 1) as demo_token,
        exists (select 1 from studio.web_links where kind = 'widget' and active) as website,
        (select ${healthState(tx)} from studio.channels c where status = 'active' order by created_at limit 1) as whatsapp,
        exists (select 1 from studio.channels) as whatsapp_started
      from studio.businesses b`;
    const client = await tx`select client_id from studio.businesses`;
    const [{ people }] = await call.deps.db.system((sys) => sys`select count(*)::int as people from studio.members where client_id = ${client[0].client_id}`);
    return { ...row, people, ai_key: !!call.deps.ai(row.ai_provider) };
  });

const getBusiness: Handler = (call) =>
  tenant(call, async (tx) => found((await tx`select *, monthly_limit_usd::float8 as monthly_limit_usd from studio.businesses`)[0]));

const updateBusiness: Handler = async (call) => {
  const values = await body(call, editBusiness);
  if (call.level !== "admin") {
    const refused = Object.keys(values).find((k) => !MANAGER_FIELDS.includes(k));
    if (refused) throw new HttpError(403, `Only the platform admin can change this: ${refused.replaceAll("_", " ")}`);
  }
  if (values.status === "active") {
    const [client] = await call.deps.db.system((tx) => tx`select c.status from studio.clients c join studio.businesses b on b.client_id = c.id where b.id = ${call.business}`);
    if (client?.status === "inactive") throw new HttpError(409, "This client is inactive. Activate the client first.");
  }
  return tenant(call, async (tx) => {
    const row = found((await tx`update studio.businesses set ${tx(columns(tx, values))} returning id`)[0]);
    await audit(tx, call, "business.update", Object.keys(values).join(", "));
    return row;
  });
};

const models: Handler = async ({ deps }) => ({
  models: await deps.db.system((tx) => tx`
    select provider, model, label, input_usd::float8, cached_input_usd::float8, output_usd::float8, verified_on::text, source_url
    from studio.ai_models where active order by output_usd, provider desc`),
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
    select c.id, c.status, c.ai_paused, c.opted_out, c.language, c.intent, c.order_number, c.assigned_to, c.last_message_at, c.last_customer_at,
      ct.name, case when ct.kind = 'whatsapp' then ct.external_id else '' end as phone, coalesce(ch.provider, l.kind) as source,
      h.reason, h.details,
      (select left(m.body, 140) from studio.messages m where m.conversation_id = c.id order by m.seq desc limit 1) as preview
    from studio.conversations c join studio.contacts ct on ct.id = c.contact_id
    left join studio.channels ch on ch.id = c.channel_id left join studio.web_links l on l.id = c.web_link_id
    left join lateral (select reason, details from studio.handovers where conversation_id = c.id and status <> 'resolved' order by created_at desc limit 1) h on true
    where (not ${waiting} or c.status in ('waiting', 'human'))
      and exists (select 1 from studio.messages m where m.conversation_id = c.id)
    order by (c.status = 'waiting') desc, c.last_message_at desc limit 100`);
};

const getConversation: Handler = (call) =>
  tenant(call, async (tx) => ({
    conversation: found((await tx`
      select c.id, c.status, c.ai_paused, c.opted_out, c.language, c.intent, c.order_number, c.summary, c.assigned_to, c.last_customer_at,
        ct.name, case when ct.kind = 'whatsapp' then ct.external_id else '' end as phone, coalesce(ch.provider, l.kind) as source
      from studio.conversations c join studio.contacts ct on ct.id = c.contact_id
      left join studio.channels ch on ch.id = c.channel_id left join studio.web_links l on l.id = c.web_link_id
      where c.id = ${call.id}`)[0]),
    messages: await tx`
      select * from (select id, seq::int as seq, direction, author, staff_email, body, status, error, created_at,
        array(select k.title from studio.knowledge_entries k where k.id = any(m.knowledge_ids)) as knowledge
      from studio.messages m where conversation_id = ${call.id} order by seq desc limit 200) x order by seq`,
    handovers: await tx`select id, number, resolution, reason, details, order_number, status, handled_by, created_at, resolved_at
      from studio.handovers where conversation_id = ${call.id} order by created_at desc limit 20`,
  }));

const JOINED = {
  en: "A member of our support team has joined this chat and will reply to you here.",
  ur: "ہماری سپورٹ ٹیم کا ایک رکن اس چیٹ میں شامل ہو گیا ہے اور آپ کو یہیں جواب دے گا۔",
  ar: "انضم أحد أعضاء فريق الدعم إلى هذه المحادثة وسيرد عليك هنا.",
  roman_ur: "Hamari support team ka aik member is chat mein shamil ho gaya hai aur aap ko yahin jawab dega.",
};

interface Target {
  id: string;
  status: string;
  language: string;
  channel_id: string | null;
  provider: string;
  phone_number_id: string;
  recipient: string;
  /** WhatsApp allows free text only within 24 hours of the customer's last message. */
  can_write: boolean;
  opted_out: boolean;
}

const OPTED_OUT = "This customer wrote STOP. Nobody can message them until they write START.";

const lockTarget = async (tx: Tx, call: Call): Promise<Target> =>
  found((await tx<Target[]>`
    select c.id, c.status, c.language, c.channel_id, c.opted_out, ch.provider, ch.phone_number_id, ct.external_id as recipient,
      c.channel_id is null or coalesce(c.last_customer_at > now() - interval '24 hours', false) as can_write
    from studio.conversations c join studio.contacts ct on ct.id = c.contact_id
    left join studio.channels ch on ch.id = c.channel_id where c.id = ${call.id} for update of c`)[0]);

/** The chat now belongs to this person, and the AI stays silent. */
async function assign(tx: Tx, call: Call): Promise<void> {
  await tx`update studio.conversations set ai_paused = true, paused_at = now(), paused_for = 'human', status = 'human', assigned_to = ${call.staff.email} where id = ${call.id}`;
  await tx`update studio.handovers set status = 'taken', handled_by = ${call.staff.email} where conversation_id = ${call.id} and status = 'open'`;
}

async function addMessage(tx: Tx, call: Call, target: Target, author: "staff" | "system", text: string): Promise<string> {
  const [message] = await tx`
    insert into studio.messages (business_id, conversation_id, direction, author, staff_email, body, status)
    values (${call.business}, ${call.id}, 'out', ${author}, ${call.staff.email}, ${text}, ${target.channel_id ? "sending" : "sent"}) returning id`;
  await tx`update studio.conversations set last_message_at = now() where id = ${call.id}`;
  return message.id;
}

/** Sends a saved message to WhatsApp. Website visitors read it from the database, so there is nothing to send. */
async function deliver(call: Call, target: Target, messageId: string, text: string): Promise<SendResult | null> {
  if (!target.channel_id) return null;
  const provider = call.deps.messaging[target.provider];
  const secrets = await tenant(call, (tx) => loadSecrets(tx, target.channel_id!, provider));
  const sent = await provider.sendText({ phoneNumberId: target.phone_number_id }, target.recipient, text, secrets);
  // Staff see the failure and decide themselves, so nothing is retried here.
  const result = !sent.ok && sent.outcome === "retry" ? { ...sent, outcome: "rejected" as const } : sent;
  await tenant(call, async (tx) => {
    await recordSend(tx, messageId, result);
    if (result.ok) await recordMessageCost(tx, call.business, call.id, target.channel_id!, target.provider);
  });
  return result;
}

const takeOver: Handler = async (call) => {
  const { target, text, messageId } = await tenant(call, async (tx) => {
    const target = await lockTarget(tx, call);
    await assign(tx, call);
    await audit(tx, call, "conversation.take_over", call.id);
    const text = JOINED[target.language as keyof typeof JOINED] ?? JOINED.en;
    const tell = target.status !== "human" && target.can_write && !target.opted_out;
    return { target, text, messageId: tell ? await addMessage(tx, call, target, "system", text) : null };
  });
  // The chat is taken over even if this message fails. The inbox shows that it was not delivered.
  if (messageId) await deliver(call, target, messageId, text);
  return { ok: true };
};

/** The AI answers again, starting with what the customer wrote meanwhile. Unfinished requests stay with the team. */
const handBack: Handler = async (call) => {
  const queued = await tenant(call, async (tx) => {
    if ((await lockTarget(tx, call)).opted_out) throw new HttpError(409, OPTED_OUT);
    found((await tx`
      update studio.conversations c set ai_paused = false, paused_at = null, paused_for = null, assigned_to = null,
        status = case when exists (select 1 from studio.handovers h where h.conversation_id = c.id and h.status <> 'resolved') then 'waiting' else 'open' end
      where id = ${call.id} returning id`)[0]);
    await tx`update studio.handovers set status = 'open', handled_by = null where conversation_id = ${call.id} and status = 'taken'`;
    await audit(tx, call, "conversation.resume_ai", call.id);
    const [missed] = await tx`
      select 1 from studio.messages where conversation_id = ${call.id} and direction = 'in' and not answered and created_at > now() - interval '24 hours' limit 1`;
    if (missed) await enqueueReply(tx, call.business, call.id, 0);
    return !!missed;
  });
  if (queued) call.deps.background(drainJobs(call.deps).catch((error) => logError(call.deps.db, call.business, "worker", error)));
  return { ok: true };
};

const RESOLVED = {
  en: (ticket: string) => `Your ticket ${ticket} has been marked as resolved. If something is still open, just write to us here.`,
  ur: (ticket: string) => `آپ کا ٹکٹ ${ticket} حل شدہ قرار دے دیا گیا ہے۔ اگر کوئی بات باقی ہو تو ہمیں یہیں لکھیں۔`,
  ar: (ticket: string) => `تم إغلاق تذكرتك ${ticket} بعد معالجتها. إذا بقي أي شيء، فاكتب لنا هنا.`,
  roman_ur: (ticket: string) => `Aap ka ticket ${ticket} resolve kar diya gaya hai. Agar koi baat baqi ho to yahin likh dein.`,
};

/** Resolves one ticket. With `tell`, the customer gets a short message in their language, plus the note. */
const resolveTicket: Handler = async (call) => {
  const { note, tell } = await body(call, z.object({ note: z.string().trim().max(1000).default(""), tell: z.boolean().default(false) }));
  const { target, text, messageId, chat } = await tenant(call, async (tx) => {
    const ticket = found((await tx`select conversation_id, number from studio.handovers where id = ${call.id} and status <> 'resolved'`)[0]);
    const chat: Call = { ...call, id: ticket.conversation_id };
    const target = await lockTarget(tx, chat);
    if (tell && target.opted_out) throw new HttpError(409, `${OPTED_OUT} Resolve it without telling the customer.`);
    if (tell && !target.can_write) throw new HttpError(409, "WhatsApp only allows free replies within 24 hours of the customer's last message. Resolve it without telling the customer.");
    await tx`update studio.handovers set status = 'resolved', resolved_at = now(), handled_by = ${call.staff.email}, resolution = ${note} where id = ${call.id}`;
    await tx`update studio.conversations c set status = 'open' where id = ${chat.id} and status = 'waiting'
      and not exists (select 1 from studio.handovers h where h.conversation_id = c.id and h.status <> 'resolved')`;
    await audit(tx, call, "ticket.resolve", ticketName(ticket.number));
    const text = [(RESOLVED[target.language as keyof typeof RESOLVED] ?? RESOLVED.en)(ticketName(ticket.number)), note].filter(Boolean).join("\n\n");
    return { target, text, chat, messageId: tell ? await addMessage(tx, chat, target, "system", text) : null };
  });
  const result = messageId ? await deliver(chat, target, messageId, text) : null;
  return { ok: true, problem: result && !result.ok ? "Resolved, but WhatsApp did not deliver the message to the customer." : "" };
};

const reopenTicket: Handler = (call) =>
  tenant(call, async (tx) => {
    const ticket = found((await tx`select conversation_id, number, reason, order_number from studio.handovers where id = ${call.id} and status = 'resolved'`)[0]);
    const { status } = await lockTarget(tx, { ...call, id: ticket.conversation_id });
    const [same] = await tx`select number from studio.handovers where conversation_id = ${ticket.conversation_id} and reason = ${ticket.reason}
      and order_number = ${ticket.order_number} and status <> 'resolved'`;
    if (same) throw new HttpError(409, `The same request is already open as ${ticketName(same.number)}`);
    await tx`update studio.handovers set status = 'open', resolved_at = null, handled_by = null where id = ${call.id}`;
    if (status !== "human") await tx`update studio.conversations set status = 'waiting' where id = ${ticket.conversation_id}`;
    await audit(tx, call, "ticket.reopen", ticketName(ticket.number));
    return { ok: true };
  });

const listTickets: Handler = (call) => {
  const show = call.query.get("show") ?? "open";
  return tenant(call, async (tx) => ({
    tickets: await tx`
      select h.id, h.number, h.reason, h.details, h.order_number, h.status, h.handled_by, h.resolution, h.created_at, h.resolved_at,
        h.conversation_id, ct.name, case when ct.kind = 'whatsapp' then ct.external_id else '' end as phone
      from studio.handovers h join studio.conversations c on c.id = h.conversation_id join studio.contacts ct on ct.id = c.contact_id
      where ${show} = 'all' or (h.status = 'resolved') = (${show} = 'resolved')
      order by case when h.status <> 'resolved' then h.created_at end nulls last, h.resolved_at desc limit 300`,
    counts: (await tx`
      select count(*) filter (where status = 'open')::int as open, count(*) filter (where status = 'taken')::int as taken,
        count(*) filter (where resolved_at > now() - interval '30 days')::int as resolved_30d,
        (extract(epoch from percentile_cont(0.5) within group (order by resolved_at - created_at) filter (where resolved_at > now() - interval '30 days')) / 60)::int as usual_minutes
      from studio.handovers`)[0],
  }));
};

const closeConversation: Handler = (call) =>
  tenant(call, async (tx) => {
    found((await tx`update studio.conversations set ai_paused = opted_out, paused_at = null, paused_for = null, status = 'closed', assigned_to = null where id = ${call.id} returning id`)[0]);
    await tx`update studio.handovers set status = 'resolved', resolved_at = now(), handled_by = coalesce(handled_by, ${call.staff.email})
      where conversation_id = ${call.id} and status <> 'resolved'`;
    // Staff dealt with these, so the AI must not answer them later.
    await tx`update studio.messages set answered = true where conversation_id = ${call.id} and direction = 'in' and not answered`;
    await audit(tx, call, "conversation.close", call.id);
    return { ok: true };
  });

const staffReply: Handler = async (call) => {
  const { text } = await body(call, z.object({ text: z.string().trim().min(1).max(4000) }));
  const { target, messageId } = await tenant(call, async (tx) => {
    const target = await lockTarget(tx, call);
    if (target.opted_out) throw new HttpError(409, OPTED_OUT);
    if (!target.can_write) throw new HttpError(409, "WhatsApp only allows free replies within 24 hours of the customer's last message.");
    await assign(tx, call);
    await tx`update studio.messages set answered = true where conversation_id = ${call.id} and direction = 'in' and not answered`;
    return { target, messageId: await addMessage(tx, call, target, "staff", text) };
  });
  const result = await deliver(call, target, messageId, text);
  if (result && !result.ok) throw new HttpError(502, result.outcome === "unknown" ? "WhatsApp did not confirm the message. It may have been sent." : `WhatsApp refused the message: ${result.error}`);
  return { status: "sent" };
};

/** Erases a customer: the chat, its messages, handovers and leads. */
const deleteConversation: Handler = (call) =>
  call.deps.db.system(async (tx) => {
    const { contact_id } = found((await tx`select contact_id from studio.conversations where id = ${call.id} and business_id = ${call.business}`)[0]);
    await tx`delete from studio.contacts where id = ${contact_id} and business_id = ${call.business}`;
    await audit(tx, call, "conversation.delete", call.id);
    return { ok: true };
  });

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
    select c.*, ${healthState(tx)} as health, array(select s.kind from studio.channel_secrets s where s.channel_id = c.id order by s.kind) as secrets_set,
      (select max(v.last_customer_at) from studio.conversations v where v.channel_id = c.id) as last_received_at,
      (select max(m.created_at) from studio.messages m join studio.conversations v on v.id = m.conversation_id
        where v.channel_id = c.id and m.direction = 'out' and m.status in ('delivered', 'read')) as last_delivered_at,
      (select count(*)::int from studio.messages m join studio.conversations v on v.id = m.conversation_id
        where v.channel_id = c.id and m.status in ('failed', 'unconfirmed') and m.created_at > now() - interval '24 hours') as undelivered_24h
    from studio.channels c order by created_at`);
  const signup = call.deps.signup;
  return {
    channels: rows.map((row) => ({ ...row, secrets_needed: call.deps.messaging[row.provider].requiredSecrets })),
    signup: signup && { app_id: signup.appId, config_id: signup.configId, graph_version: signup.graphVersion },
  };
};

const createChannel: Handler = async (call) => {
  const values = await body(call, newChannel);
  return tenant(call, async (tx) => {
    const [row] = await tx`insert into studio.channels ${tx({ ...values, business_id: call.business })} returning id`;
    await audit(tx, call, "channel.create", `${values.provider} ${values.phone_number_id}`);
    return row;
  });
};

const loadChannel = (call: Call) =>
  tenant(call, async (tx) => {
    const channel = found((await tx<(ChannelRow & { is_test: boolean })[]>`select * from studio.channels where id = ${call.id}`)[0]);
    const provider = call.deps.messaging[channel.provider];
    return { channel, provider, secrets: await loadSecrets(tx, call.id, provider) };
  });

const updateChannel: Handler = async (call) => {
  const { status } = await body(call, z.object({ status: z.enum(["active", "inactive"]) }));
  if (status === "active") {
    const { channel, provider, secrets } = await loadChannel(call);
    if (!channel.is_test && !call.deps.settings.whatsappProduction) throw new HttpError(409, "Real WhatsApp numbers are switched off until Meta's approvals are in place. Use a test number.");
    const missing = provider.requiredSecrets.filter((kind) => !secrets[kind]);
    if (missing.length) throw new HttpError(409, `Add these first: ${missing.join(", ").replaceAll("_", " ")}`);
    const subscribed = await provider.subscribe?.(accountOf(channel), secrets);
    if (subscribed && !subscribed.ok) throw new HttpError(409, `The number stays off. ${subscribed.detail}`);
  }
  return tenant(call, async (tx) => {
    found((await tx`update studio.channels set status = ${status}, checked_at = null where id = ${call.id} returning id`)[0]);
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
    await tx`update studio.channels set checked_at = null where id = ${call.id}`; // The next check runs within a minute.
    await audit(tx, call, "channel.set_secret", kind); // The value itself is never logged or returned.
    return { ok: true };
  });
};

const checkNow: Handler = async (call) => {
  const { ok, detail } = await checkChannel(call.deps, (await loadChannel(call)).channel);
  return { ok, detail };
};

/** Finishes Meta's signup window for a number that stays on the WhatsApp Business app. The number starts switched off. */
const signUp: Handler = async (call) => {
  const { code, waba_id } = await body(call, z.object({ code: z.string().min(10).max(2000), waba_id: z.string().regex(/^[0-9]{5,40}$/) }));
  if (!call.deps.signup) throw new HttpError(409, "Meta's signup is not available yet");
  const result = await call.deps.signup.connect(code, waba_id);
  if (!result.ok) throw new HttpError(502, result.detail);
  return tenant(call, async (tx) => {
    const [row] = await tx`insert into studio.channels ${tx({
      business_id: call.business, provider: "meta", phone_number_id: result.phoneNumberId, display_number: result.displayNumber,
      app_id: call.deps.signup!.appId, waba_id, is_test: false, onboarding: "coexistence",
    })} returning id`;
    for (const [kind, value] of Object.entries({ access_token: result.accessToken, app_secret: result.appSecret, verify_token: randomToken() })) {
      await tx`select studio.set_channel_secret(${row.id}, ${kind}, ${value})`;
    }
    await audit(tx, call, "channel.create", `coexistence ${result.phoneNumberId}`);
    return row;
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
    chats: (await tx`select
      (select count(*)::int from studio.conversations where created_at > now() - interval '30 days') as conversations,
      (select count(*)::int from studio.messages where direction = 'in' and created_at > now() - interval '30 days') as customer_messages,
      (select count(*)::int from studio.messages where author = 'ai' and created_at > now() - interval '30 days') as ai_replies,
      (select count(*)::int from studio.handovers where created_at > now() - interval '30 days') as handovers,
      (select count(*)::int from studio.leads where created_at > now() - interval '30 days') as leads`)[0],
    reasons: await tx`select reason, count(*)::int as count from studio.handovers where created_at > now() - interval '30 days' group by 1 order by 2 desc`,
    languages: await tx`select language, count(*)::int as count from studio.conversations where language <> '' and created_at > now() - interval '30 days' group by 1 order by 2 desc`,
    rates: await tx`select provider, usd_per_reply::float8, free_per_month, verified_on::text, source_url, note from studio.messaging_rates order by provider`,
  }));

// Routing ----------------------------------------------------------------------------------------

const B = "/businesses/:business";
const ROUTES: [method: string, path: string, level: Level, handler: Handler][] = [
  ["GET", "/me", "agent", async ({ staff }) => staff],
  ["GET", "/overview", "agent", overview],
  ["GET", "/models", "agent", models],
  ["GET", "/system", "admin", system],
  ["GET", "/clients", "admin", listClients],
  ["POST", "/clients", "admin", createClient],
  ["PATCH", "/clients/:id", "admin", updateClient],
  ["PUT", "/clients/:id/people", "admin", (call) => setMember(call, call.id)],
  ["PUT", "/plans", "admin", savePlan],
  ["POST", "/businesses", "admin", createBusiness],
  ["GET", "/setup", "admin", setupOptions],
  ["POST", "/setup", "admin", setUpClient],
  ["GET", `${B}/setup`, "agent", setupProgress],
  ["GET", B, "agent", getBusiness],
  ["PATCH", B, "manager", updateBusiness],
  ["GET", `${B}/team`, "manager", listTeam],
  ["PUT", `${B}/team`, "manager", async (call) => setMember(call, await clientOf(call))],
  ["GET", `${B}/knowledge`, "agent", listKnowledge],
  ["POST", `${B}/knowledge`, "agent", createKnowledge],
  ["PATCH", `${B}/knowledge/:id`, "manager", updateKnowledge],
  ["POST", `${B}/knowledge/:id/approve`, "admin", approveKnowledge],
  ["GET", `${B}/conversations`, "agent", listConversations],
  ["GET", `${B}/conversations/:id`, "agent", getConversation],
  ["POST", `${B}/conversations/:id/take-over`, "agent", takeOver],
  ["POST", `${B}/conversations/:id/resume`, "agent", handBack],
  ["POST", `${B}/conversations/:id/close`, "agent", closeConversation],
  ["POST", `${B}/conversations/:id/reply`, "agent", staffReply],
  ["DELETE", `${B}/conversations/:id`, "manager", deleteConversation],
  ["GET", `${B}/tickets`, "agent", listTickets],
  ["POST", `${B}/tickets/:id/resolve`, "agent", resolveTicket],
  ["POST", `${B}/tickets/:id/reopen`, "agent", reopenTicket],
  ["GET", `${B}/leads`, "agent", listLeads],
  ["PATCH", `${B}/leads/:id`, "agent", updateLead],
  ["GET", `${B}/channels`, "manager", listChannels],
  ["POST", `${B}/channels`, "admin", createChannel],
  ["PATCH", `${B}/channels/:id`, "admin", updateChannel],
  ["PUT", `${B}/channels/:id/secret`, "admin", setSecret],
  ["POST", `${B}/channels/:id/check`, "manager", checkNow],
  ["POST", `${B}/signup`, "admin", signUp],
  ["GET", `${B}/links`, "agent", listLinks],
  ["POST", `${B}/links`, "manager", createLink],
  ["PATCH", `${B}/links/:id`, "manager", updateLink],
  ["GET", `${B}/usage`, "agent", usage],
];
const UUID = "([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})";
const COMPILED = ROUTES.map(([method, path, level, handler]) => {
  const names = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]);
  return { method, level, handler, names, pattern: new RegExp(`^${path.replace(/:\w+/g, UUID)}$`) };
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

/** Admins may do anything. Members get their role at the client that owns the business. */
async function levelFor(deps: Deps, staff: Staff, business: string | undefined): Promise<Level> {
  if (staff.role === "admin") return "admin";
  if (!business) return "agent";
  const member = await deps.db.system(async (tx) => (await tx<{ role: Level }[]>`
    select m.role from studio.members m join studio.businesses b on b.client_id = m.client_id
    where b.id = ${business} and m.email = ${staff.email}`)[0]);
  // The same answer as for a business that does not exist, so nobody can probe for other clients.
  return found(member).role;
}

export async function admin(req: Request, deps: Deps, path: string): Promise<Response> {
  const headers = {
    "access-control-allow-origin": deps.settings.dashboardOrigins.find((o) => o === req.headers.get("origin")) ?? deps.settings.dashboardOrigins[0],
    vary: "Origin",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-max-age": "600",
  };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  try {
    const staff = await signIn(req, deps);
    for (const route of COMPILED) {
      const match = route.method === req.method && route.pattern.exec(path);
      if (!match) continue;
      const params = Object.fromEntries(route.names.map((name, i) => [name, match[i + 1]]));
      const level = await levelFor(deps, staff, params.business);
      if (RANK[level] < RANK[route.level]) throw new HttpError(403, `Only ${route.level === "admin" ? "the platform admin" : "a manager"} can do this`);
      const call: Call = { req, deps, staff, level, business: params.business ?? "", id: params.id ?? "", query: new URL(req.url).searchParams };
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
