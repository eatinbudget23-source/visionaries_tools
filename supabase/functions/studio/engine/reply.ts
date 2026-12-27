import type { AiUsage } from "../ai/types.ts";
import { type Deps, logError } from "../deps.ts";
import type { Tx } from "../db.ts";
import type { Secrets, SendResult } from "../messaging/types.ts";
import { alertTeam } from "./alerts.ts";
import { loadSecrets, recordMessageCost, recordSend } from "./channels.ts";
import { claimJob, type Job, MAX_ATTEMPTS, MISSING_FACT, openHandover, recoverJobs } from "./jobs.ts";
import { asDraft, type Business, type Draft, DRAFT_SCHEMA, type Entry, notes, systemPrompt } from "./prompt.ts";
import { problemsWith } from "./validate.ts";

const HISTORY = 12;

const HANDOVER_TEXT = {
  en: "Thank you! Our team will check this and reply to you here.",
  ur: "شکریہ! ہماری ٹیم اسے دیکھ کر آپ کو یہیں جواب دے گی۔",
  ar: "شكرًا لك! سيراجع فريقنا هذا ويرد عليك هنا.",
  roman_ur: "Shukriya! Hamari team ise dekh kar aap ko yahin jawab degi.",
};

/** Requests that only a person can finish. */
const STAFF_REQUESTS = ["order_status", "cancellation", "refund", "complaint"];
const TOLD_TO_CUSTOMER = [...STAFF_REQUESTS, "human_request", "appointment"];

/** Added to the reply that opens a request, so the customer always learns that a person has it now. */
const REQUEST_SENT = {
  en: (order: string) => `Your request${order && ` about order ${order}`} has been sent to our support team. They will reply to you here. Meanwhile, you can ask me anything else.`,
  ur: (order: string) => `آپ کی درخواست${order && ` (آرڈر ${order})`} ہماری سپورٹ ٹیم کو بھیج دی گئی ہے۔ ٹیم آپ کو یہیں جواب دے گی۔ اس دوران آپ مجھ سے کچھ اور پوچھ سکتے ہیں۔`,
  ar: (order: string) => `تم إرسال طلب المساعدة${order && ` بخصوص الطلب ${order}`} إلى فريق الدعم، وسيرد عليك هنا. يمكنك في هذه الأثناء أن تسألني عن أي شيء آخر.`,
  roman_ur: (order: string) => `Aap ki request${order && ` (order ${order})`} hamari support team ko bhej di gayi hai. Team aap ko yahin jawab degi. Is dauran aap mujh se kuch aur pooch sakte hain.`,
};

interface Conversation {
  id: string;
  status: string;
  ai_paused: boolean;
  language: string;
  order_number: string;
  summary: string;
  channel_id: string | null;
  provider: string | null;
  phone_number_id: string | null;
  recipient: string;
}

interface Context {
  business: Business;
  conversation: Conversation;
  entries: Entry[];
  history: { id: string; direction: string; body: string; answered: boolean }[];
  lead: Record<string, string>;
  openRequests: string[];
  overLimit: "" | "spending" | "plan";
  resend: { id: string; body: string } | null;
}

interface Outcome {
  reply: string;
  draft: Draft | null;
  handover: { reason: string; details: string } | null;
}

/** Works through due jobs. Safe to run from several places at once. */
export async function drainJobs(deps: Deps, max = 20): Promise<number> {
  await deps.db.system((tx) => tx`select studio.resume_idle_chats()`);
  await recoverJobs(deps.db);
  let done = 0;
  while (done < max) {
    const job = await claimJob(deps.db);
    if (!job) break;
    await runJob(deps, job);
    done++;
  }
  await alertTeam(deps);
  return done;
}

export async function runJob(deps: Deps, job: Job): Promise<void> {
  try {
    await answer(deps, job);
  } catch (error) {
    await logError(deps.db, job.business_id, "reply", error);
    await retryOrHandOver(deps, job, (error as Error).message);
  }
}

async function answer(deps: Deps, job: Job): Promise<void> {
  const context = await deps.db.tenant(job.business_id, (tx) => load(tx, job, deps.settings.platformLimitUsd));
  if (!context) return finish(deps, job);

  let message = context.resend;
  if (!message) {
    const outcome = await compose(deps, job, context);
    message = await deps.db.tenant(job.business_id, (tx) => save(tx, job, context, outcome));
    if (!message) return finish(deps, job); // Staff paused the AI while it was thinking.
  }

  const { conversation } = context;
  if (conversation.channel_id) {
    const provider = deps.messaging[conversation.provider!];
    const secrets: Secrets = await deps.db.tenant(job.business_id, (tx) => loadSecrets(tx, conversation.channel_id!, provider));
    const result = await provider.sendText({ phoneNumberId: conversation.phone_number_id! }, conversation.recipient, message.body, secrets);
    // If this fails after a successful send, a retry could send the reply twice. The job is left
    // as running instead, and recoverJobs passes it to staff when its lease ends.
    const saved = await deps.db.tenant(job.business_id, async (tx) => {
      await recordSend(tx, message!.id, result);
      if (result.ok) await recordMessageCost(tx, job.business_id, conversation.id, conversation.channel_id!, conversation.provider!);
      return true;
    }).catch((error) => logError(deps.db, job.business_id, "send", error));
    if (!saved) return;
    if (!result.ok) return sendFailed(deps, job, message.id, result);
  }
  await finish(deps, job);
}

/** Returns null when there is nothing the AI should answer. */
async function load(tx: Tx, job: Job, platformLimitUsd: number): Promise<Context | null> {
  const [business] = await tx<Business[]>`select * from studio.businesses`;
  const [conversation] = await tx<Conversation[]>`
    select c.id, c.status, c.ai_paused, c.language, c.order_number, c.summary, c.channel_id,
      ch.provider, ch.phone_number_id, ct.external_id as recipient
    from studio.conversations c
    join studio.contacts ct on ct.id = c.contact_id
    left join studio.channels ch on ch.id = c.channel_id
    where c.id = ${job.conversation_id}`;
  if (!business || !conversation) return null;

  // A reply that the provider asked us to send later. It was approved before, so it is not rewritten.
  const [resend] = await tx<{ id: string; body: string }[]>`select id, body from studio.messages where job_id = ${job.id} and status = 'sending'`;
  if (!resend && (business.status !== "active" || business.ai_paused || conversation.ai_paused || conversation.status === "closed")) return null;

  const history = await tx<Context["history"]>`
    select * from (
      select id, seq, direction, body, answered from studio.messages
      where conversation_id = ${job.conversation_id} and status <> 'failed' order by seq desc limit ${HISTORY}
    ) recent order by seq`;
  if (!resend && !history.some((m) => m.direction === "in" && !m.answered)) return null;

  const entries = await tx<Entry[]>`select id, topic, title, content from studio.knowledge_entries where status = 'approved' order by created_at, id`;
  const [lead] = await tx<{ data: Record<string, string> }[]>`select data from studio.leads where conversation_id = ${job.conversation_id} order by updated_at desc limit 1`;
  const requests = await tx<{ reason: string; order_number: string }[]>`
    select reason, order_number from studio.handovers where conversation_id = ${job.conversation_id} and status <> 'resolved' order by created_at`;
  const [spend] = await tx<{ total: string }[]>`select coalesce(sum(cost_usd), 0) as total from studio.usage_events where created_at >= date_trunc('month', now())`;
  const [{ total: platform }] = await tx<{ total: string }[]>`select studio.platform_ai_spend() as total`;
  const [{ allowed }] = await tx<{ allowed: boolean }[]>`select studio.plan_allows_reply() as allowed`;
  const overSpend = Number(spend.total) >= Number(business.monthly_limit_usd) || Number(platform) >= platformLimitUsd;
  return {
    business, conversation, entries, history, resend: resend ?? null,
    lead: lead?.data ?? {},
    openRequests: requests.map((r) => `${r.reason}${r.order_number && `, order ${r.order_number}`}`),
    overLimit: overSpend ? "spending" : allowed ? "" : "plan",
  };
}

async function compose(deps: Deps, job: Job, context: Context): Promise<Outcome> {
  const { business, conversation, entries, history } = context;
  const pending = history.filter((m) => m.direction === "in" && !m.answered).map((m) => m.body).join("\n");
  const language = guessLanguage(pending, conversation.language);
  const giveUp = (reason: string, details: string, draft: Draft | null = null): Outcome => ({
    reply: HANDOVER_TEXT[language], draft, handover: { reason, details },
  });

  if (context.overLimit === "spending") return giveUp("spending_limit", "The monthly spending limit has been reached.");
  if (context.overLimit === "plan") return giveUp("plan_limit", "The plan's monthly AI replies have been used.");
  const ai = deps.ai(business.ai_provider);
  if (!ai) return giveUp("assistant_problem", `No API key is set for ${business.ai_provider}.`);

  const system = systemPrompt(business, entries);
  const messages = [
    { role: "user" as const, content: notes(conversation.summary, conversation.order_number, context.lead, context.openRequests) },
    ...history.map((m) => ({ role: m.direction === "in" ? ("user" as const) : ("assistant" as const), content: m.body })),
  ];
  const customerText = history.filter((m) => m.direction === "in").map((m) => m.body).join("\n");

  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const retryNote = `Your draft was not sent because: ${problems.join(" ")} Write a corrected reply. If you cannot, say that the team will check and set "handover" to true.`;
    const result = await ai.generate({
      model: business.ai_model,
      effort: business.ai_effort,
      system,
      messages: attempt === 0 ? messages : [...messages, { role: "user", content: retryNote }],
      schema: DRAFT_SCHEMA,
    });
    await deps.db.tenant(job.business_id, (tx) => recordAiCost(tx, job, business, result.usage));
    const draft = asDraft(result.data);
    if (!draft) {
      problems = [result.problem ?? "The output did not have the agreed shape."];
      continue;
    }
    // The latest message decides the script; the whole visible chat may supply an order number.
    problems = problemsWith(draft, business, entries, customerText, pending);
    if (problems.length === 0) return { reply: draft.reply.trim(), draft, handover: handoverFor(draft) };
  }
  return giveUp("answer_not_verified", problems.join(" "));
}

/** Rules that hold whatever the model decided. */
function handoverFor(draft: Draft): Outcome["handover"] {
  const details = draft.handover_reason || draft.summary;
  if (draft.request_type === "human_request") return { reason: "human_request", details };
  if (STAFF_REQUESTS.includes(draft.request_type) && draft.order_number) return { reason: draft.request_type, details };
  if (draft.handover) return { reason: TOLD_TO_CUSTOMER.includes(draft.request_type) ? draft.request_type : MISSING_FACT, details };
  return null;
}

/** Saves the reply and its effects together, unless staff stepped in while the AI was working. */
async function save(tx: Tx, job: Job, context: Context, outcome: Outcome): Promise<{ id: string; body: string } | null> {
  const { business, conversation, entries, history } = context;
  const { draft, handover } = outcome;
  const [now] = await tx<{ ai_paused: boolean; status: string }[]>`select ai_paused, status from studio.conversations where id = ${conversation.id} for update`;
  const [owner] = await tx<{ ai_paused: boolean; status: string }[]>`select ai_paused, status from studio.businesses`;
  if (now.ai_paused || now.status === "closed" || owner.ai_paused || owner.status !== "active") return null;

  const orderNumber = (draft?.order_number || conversation.order_number).slice(0, 60);
  let reply = outcome.reply;
  if (handover) {
    const order = STAFF_REQUESTS.includes(handover.reason) ? orderNumber : "";
    const created = await openHandover(tx, business.id, conversation.id, handover.reason, handover.details, order);
    if (created && draft && TOLD_TO_CUSTOMER.includes(handover.reason)) {
      reply += `\n\n${REQUEST_SENT[draft.language === "other" ? "en" : draft.language](order)}`;
    }
  }

  const cited = (draft?.used_entries ?? []).map((id) => entries[Number(id.slice(1)) - 1].id);
  const [message] = await tx<{ id: string; body: string }[]>`
    insert into studio.messages (business_id, conversation_id, job_id, direction, author, body, status, knowledge_ids)
    values (${business.id}, ${conversation.id}, ${job.id}, 'out', ${draft ? "ai" : "system"}, ${reply},
      ${conversation.channel_id ? "sending" : "sent"}, ${cited}::uuid[])
    returning id, body`;
  const answered = history.filter((m) => m.direction === "in" && !m.answered).map((m) => m.id);
  await tx`update studio.messages set answered = true where id = any(${answered}::uuid[])`;

  await tx`
    update studio.conversations set last_message_at = now(), order_number = ${orderNumber},
      language = ${draft?.language ?? conversation.language},
      intent = coalesce(${knownIntent(draft, business)}, intent),
      summary = ${(draft?.summary ?? conversation.summary).slice(0, 600)}
    where id = ${conversation.id}`;
  if (draft && draft.lead_kind !== "none") await saveLead(tx, business, conversation.id, draft);
  return message;
}

function knownIntent(draft: Draft | null, business: Business): string | null {
  return business.intents.some((i) => i.key === draft?.intent) ? draft!.intent : null;
}

async function saveLead(tx: Tx, business: Business, conversationId: string, draft: Draft): Promise<void> {
  const allowed = new Set(business.lead_fields.map((f) => f.key));
  const given = Object.fromEntries(
    draft.lead_fields.filter((f) => allowed.has(f.key) && f.value.trim()).map((f) => [f.key, f.value.trim().slice(0, 300)]),
  );
  if ("phone" in given && given.phone.replace(/\D/g, "").length < 10) delete given.phone;
  if (Object.keys(given).length === 0) return;
  const required = business.lead_fields.filter((f) => f.required).map((f) => f.key);
  await tx`
    insert into studio.leads as l (business_id, conversation_id, kind, data) values (${business.id}, ${conversationId}, ${draft.lead_kind}, ${tx.json(given)})
    on conflict (conversation_id, kind) do update set data = l.data || excluded.data`;
  await tx`
    update studio.leads set status = 'qualified'
    where conversation_id = ${conversationId} and kind = ${draft.lead_kind} and status = 'collecting'
      and ${required.length} > 0 and data ?& ${required}::text[]`;
}

async function recordAiCost(tx: Tx, job: Job, business: Business, usage: AiUsage): Promise<void> {
  await tx`
    insert into studio.usage_events (business_id, conversation_id, kind, provider, model,
      input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, cost_usd)
    select ${business.id}, ${job.conversation_id}, 'ai', provider, model,
      ${usage.input}, ${usage.cachedInput}, ${usage.cacheWrite}, ${usage.output},
      (${usage.input} * input_usd + ${usage.cachedInput} * cached_input_usd
        + ${usage.cacheWrite} * cache_write_usd + ${usage.output} * output_usd) / 1000000
    from studio.ai_models where provider = ${business.ai_provider} and model = ${business.ai_model}`;
}

async function finish(deps: Deps, job: Job): Promise<void> {
  await deps.db.tenant(job.business_id, (tx) => tx`update studio.jobs set status = 'done', locked_until = null where id = ${job.id}`);
}

async function sendFailed(deps: Deps, job: Job, messageId: string, result: SendResult & { ok: false }): Promise<void> {
  await logError(deps.db, job.business_id, "send", result.error);
  if (result.outcome === "retry" && job.attempts < MAX_ATTEMPTS) return retryOrHandOver(deps, job, result.error);
  await deps.db.tenant(job.business_id, async (tx) => {
    await tx`update studio.messages set status = 'failed' where id = ${messageId} and status = 'sending'`;
    await tx`update studio.jobs set status = 'failed', locked_until = null, last_error = ${result.error} where id = ${job.id}`;
    await openHandover(tx, job.business_id, job.conversation_id, "delivery_problem", result.error);
  });
}

async function retryOrHandOver(deps: Deps, job: Job, error: string): Promise<void> {
  await deps.db.tenant(job.business_id, async (tx) => {
    const [other] = await tx`select 1 from studio.jobs where conversation_id = ${job.conversation_id} and status = 'queued'`;
    const [pending] = await tx`select 1 from studio.messages where job_id = ${job.id} and status = 'sending'`;
    const wait = `${10 * 3 ** (job.attempts - 1)} seconds`;
    if (job.attempts < MAX_ATTEMPTS && (pending || !other)) {
      // If a newer message already queued a job, fold it into this one so the order is kept.
      if (other) await tx`update studio.jobs set status = 'done' where conversation_id = ${job.conversation_id} and status = 'queued'`;
      await tx`update studio.jobs set status = 'queued', run_after = now() + ${wait}::interval, locked_until = null, last_error = ${error.slice(0, 300)} where id = ${job.id}`;
      return;
    }
    await tx`update studio.jobs set status = 'failed', locked_until = null, last_error = ${error.slice(0, 300)} where id = ${job.id}`;
    if (!other) await openHandover(tx, job.business_id, job.conversation_id, "assistant_problem", "The assistant could not answer.");
  });
}

const ROMAN_URDU = /\b(hai|hain|kya|kia|kaise|kese|mujhe|mera|meri|mere|nahi|nahin|aap|ap|kab|kahan|karna|krna|chahiye|chahye|shukriya|salam|bhai|ka|ki|ko|se|mein|ho|hoon)\b/gi;

export function guessLanguage(text: string, previous: string): keyof typeof HANDOVER_TEXT {
  // Urdu has letters that Arabic does not, and the other way round.
  if (/[ٹڈڑںےہھگچپکی]/.test(text)) return "ur";
  if (/[ةيكىأإ]/.test(text)) return "ar";
  if (/[\u0600-\u06ff]/.test(text)) return previous === "ar" ? "ar" : "ur";
  if ((text.match(ROMAN_URDU) ?? []).length >= 2) return "roman_ur";
  if (previous === "roman_ur" && text.length < 25) return "roman_ur";
  return "en";
}
