import { readBody } from "../http.ts";
import { type Deps, logError } from "../deps.ts";
import type { Tx } from "../db.ts";
import { loadSecrets } from "../engine/channels.ts";
import { enqueueReply } from "../engine/jobs.ts";
import { drainJobs } from "../engine/reply.ts";
import type { BusinessMessage, DeliveryStatus, InboundMessage } from "../messaging/types.ts";

interface Channel {
  id: string;
  business_id: string;
  provider: string;
  phone_number_id: string;
  app_id: string;
  status: string;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

/** GET and POST /webhook/:channelId */
export async function webhook(req: Request, deps: Deps, channelId: string): Promise<Response> {
  const channel = UUID.test(channelId)
    ? await deps.db.system(async (tx) => (await tx<Channel[]>`select * from studio.channels where id = ${channelId}`)[0])
    : undefined;
  if (!channel) return new Response("Not found", { status: 404 });
  const provider = deps.messaging[channel.provider];
  const secrets = await deps.db.tenant(channel.business_id, (tx) => loadSecrets(tx, channel.id, provider));

  if (req.method === "GET") {
    const challenge = await provider.verifySubscription?.(new URL(req.url), secrets);
    return challenge ? new Response(challenge) : refuse(deps, channel, "Refused a webhook check: the verify token is not the saved one");
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const raw = await readBody(req, 3_500_000); // Meta sends up to 3 MB.
  if (!(await provider.authenticate(req.headers, raw, secrets))) {
    return refuse(deps, channel, "Refused a webhook call: its signature does not match. If customers get no replies, check the saved app secret");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  for (const account of provider.disconnected?.(payload) ?? []) await switchOff(deps, channel, account);

  let queued = false;
  for (const batch of provider.parse(payload)) {
    const target = await resolveChannel(deps, channel, batch.phoneNumberId);
    if (!target) {
      await logError(deps.db, channel.business_id, "webhook", "Ignored a message for a phone number this app is not connected to");
      continue;
    }
    if (target.status !== "active") continue;
    queued = (await deps.db.tenant(target.business_id, async (tx) => {
      for (const status of batch.statuses) await saveStatus(tx, status);
      for (const echo of batch.echoes) await saveEcho(tx, target, echo);
      let any = false;
      for (const message of batch.messages) any = (await saveInbound(tx, target, message, deps.settings.debounceMs)) || any;
      return any;
    })) || queued;
  }
  // An error above returns 500, so the provider sends the same call again. Duplicates are ignored.
  if (queued) {
    deps.background(
      new Promise((resolve) => setTimeout(resolve, deps.settings.debounceMs + 200))
        .then(() => drainJobs(deps))
        .catch((error) => logError(deps.db, channel.business_id, "worker", error)),
    );
  }
  return new Response("OK");
}

/** Shows a wrong credential under System health. Logged at most every ten minutes, because anyone can call this address. */
async function refuse(deps: Deps, channel: Channel, reason: string): Promise<Response> {
  const [recent] = await deps.db.system((tx) => tx`
    select 1 from studio.error_log where business_id = ${channel.business_id} and message = ${reason} and created_at > now() - interval '10 minutes' limit 1`);
  if (!recent) await logError(deps.db, channel.business_id, "webhook", reason);
  return new Response("Forbidden", { status: 403 });
}

/** One Meta app can serve several numbers. A number is only accepted if it belongs to the same app. */
async function resolveChannel(deps: Deps, channel: Channel, phoneNumberId: string): Promise<Channel | undefined> {
  if (channel.phone_number_id === phoneNumberId) return channel;
  if (!channel.app_id) return undefined;
  return deps.db.system(async (tx) => (await tx<Channel[]>`
    select * from studio.channels
    where provider = ${channel.provider} and phone_number_id = ${phoneNumberId} and app_id = ${channel.app_id}`)[0]);
}

async function saveInbound(tx: Tx, channel: Channel, message: InboundMessage, debounceMs: number): Promise<boolean> {
  const business = channel.business_id;
  const [contact] = await tx<{ id: string }[]>`
    insert into studio.contacts as c (business_id, kind, external_id, name) values (${business}, 'whatsapp', ${message.from}, ${message.name})
    on conflict (business_id, kind, external_id) do update set name = coalesce(nullif(excluded.name, ''), c.name) returning id`;
  const [conversation] = await tx<{ id: string; business_paused: boolean }[]>`
    insert into studio.conversations as c (business_id, contact_id, channel_id) values (${business}, ${contact.id}, ${channel.id})
    on conflict (channel_id, contact_id) where channel_id is not null do update set updated_at = now()
    returning id, (select ai_paused or status <> 'active' from studio.businesses) as business_paused`;
  // The database pauses the chat for good. Only the customer can lift it, by writing START.
  const optOut = /^\s*(stop|unsubscribe)\s*[.!]?\s*$/i.test(message.text);
  const [saved] = await tx`
    insert into studio.messages (business_id, conversation_id, direction, author, kind, body, provider_message_id, answered)
    values (${business}, ${conversation.id}, 'in', 'customer', ${message.kind}, ${message.text}, ${message.id}, ${optOut})
    on conflict (business_id, provider_message_id) do nothing returning id`;
  if (!saved) return false;

  const [{ ai_paused }] = await tx<{ ai_paused: boolean }[]>`select ai_paused from studio.conversations where id = ${conversation.id}`;
  await tx`
    update studio.conversations set last_customer_at = now(), last_message_at = now(),
      status = case when ${optOut} then 'closed' when status = 'closed' then ${ai_paused ? "waiting" : "open"} else status end
    where id = ${conversation.id}`;
  if (ai_paused || conversation.business_paused) return false;
  await enqueueReply(tx, business, conversation.id, debounceMs);
  return true;
}

/** The owner answered in the WhatsApp Business app. That counts as a person taking over, so the AI stays silent. */
async function saveEcho(tx: Tx, channel: Channel, echo: BusinessMessage): Promise<void> {
  const business = channel.business_id, owner = "WhatsApp Business app";
  const [contact] = await tx<{ id: string }[]>`
    insert into studio.contacts (business_id, kind, external_id) values (${business}, 'whatsapp', ${echo.to})
    on conflict (business_id, kind, external_id) do update set external_id = excluded.external_id returning id`;
  const [conversation] = await tx<{ id: string }[]>`
    insert into studio.conversations (business_id, contact_id, channel_id) values (${business}, ${contact.id}, ${channel.id})
    on conflict (channel_id, contact_id) where channel_id is not null do update set updated_at = now() returning id`;
  const [saved] = await tx`
    insert into studio.messages (business_id, conversation_id, direction, author, staff_email, body, status, provider_message_id)
    values (${business}, ${conversation.id}, 'out', 'staff', ${owner}, ${echo.text}, 'sent', ${echo.id})
    on conflict (business_id, provider_message_id) do nothing returning id`;
  if (!saved) return;
  await tx`update studio.messages set answered = true where conversation_id = ${conversation.id} and direction = 'in' and not answered`;
  await tx`update studio.conversations set ai_paused = true, paused_at = now(), paused_for = 'human', status = 'human', assigned_to = ${owner}, last_message_at = now() where id = ${conversation.id}`;
  await tx`update studio.handovers set status = 'taken', handled_by = ${owner} where conversation_id = ${conversation.id} and status = 'open'`;
}

/** The business removed our app from its WhatsApp account. Only numbers of the app that signed this call are touched. */
async function switchOff(deps: Deps, channel: Channel, account: string): Promise<void> {
  const detail = "The business disconnected this number from the app. Connect it again to go on.";
  const numbers = await deps.db.system((tx) => tx<{ business_id: string }[]>`
    update studio.channels set status = 'inactive', health_ok = false, health_detail = ${detail}, checked_at = now()
    where provider = ${channel.provider} and waba_id = ${account} and waba_id <> '' and (id = ${channel.id} or (app_id <> '' and app_id = ${channel.app_id}))
    returning business_id`);
  for (const n of numbers) await logError(deps.db, n.business_id, "webhook", `WhatsApp: ${detail}`);
}

const ORDER = ["sending", "unconfirmed", "sent", "delivered", "read"];

async function saveStatus(tx: Tx, update: DeliveryStatus): Promise<void> {
  // Updates can arrive out of order. A message that was read never goes back to delivered.
  const lower = update.status === "failed" ? ["sending", "unconfirmed", "sent"] : ORDER.slice(0, ORDER.indexOf(update.status));
  await tx`
    update studio.messages set status = ${update.status}, error = ${update.error ?? null}
    where provider_message_id = ${update.id} and direction = 'out' and status = any(${lower}::text[])`;
}
