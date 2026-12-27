import type { BusinessMessage, DeliveryStatus, InboundMessage, SendResult, WebhookBatch } from "./types.ts";

// Meta's Cloud API message format. 360dialog uses the same one, so both providers share this file.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const STATUSES = new Set(["sent", "delivered", "read", "failed"]);

export function parseCloudApi(payload: unknown): WebhookBatch[] {
  const batches: WebhookBatch[] = [];
  for (const entry of list(obj(payload).entry)) {
    for (const change of list(entry.changes)) {
      // Past chats and contacts that Meta can share (history, smb_app_state_sync) are left out on purpose.
      if (change.field !== "messages" && change.field !== "smb_message_echoes") continue;
      const value = obj(change.value);
      const phoneNumberId = str(obj(value.metadata).phone_number_id);
      if (!phoneNumberId) continue;
      const names = new Map(list(value.contacts).map((c) => [str(c.wa_id) || str(c.user_id), str(obj(c.profile).name)]));
      batches.push({
        phoneNumberId,
        messages: list(value.messages).flatMap((m) => toMessage(m, names)),
        statuses: list(value.statuses).flatMap(toStatus),
        echoes: list(value.message_echoes).flatMap(toEcho),
      });
    }
  }
  return batches;
}

/** Accounts whose owner removed our app, for example in the settings of the WhatsApp Business app. */
export const disconnectedAccounts = (payload: unknown): string[] =>
  list(obj(payload).entry).flatMap((entry) =>
    list(entry.changes)
      .filter((change) => change.field === "account_update" && obj(change.value).event === "PARTNER_REMOVED")
      .map((change) => str(obj(obj(change.value).waba_info).waba_id) || str(entry.id)));

const textOf = (m: Json, kind: string, sender: string): string => {
  const interactive = obj(m.interactive);
  return (
    str(obj(m.text).body) ||
    str(obj(m.button).text) ||
    str(obj(interactive.button_reply).title) ||
    str(obj(interactive.list_reply).title) ||
    [str(obj(m[kind]).caption), `[${sender} sent a ${kind} message, which the assistant cannot open]`].filter(Boolean).join("\n")
  ).slice(0, 4096);
};

function toEcho(m: Json): BusinessMessage[] {
  const id = str(m.id), to = str(m.to) || str(m.to_user_id), kind = str(m.type) || "unknown";
  if (!id || !to || kind === "reaction" || kind === "system") return [];
  return [{ id, to, text: textOf(m, kind, "The business") }];
}

function toMessage(m: Json, names: Map<string, string>): InboundMessage[] {
  const id = str(m.id);
  // Meta leaves the phone number out for some customers with a username, and sends only their user ID.
  const from = str(m.from) || str(m.from_user_id);
  const kind = str(m.type) || "unknown";
  // Reactions and system notices need no answer.
  if (!id || !from || kind === "reaction" || kind === "system") return [];
  return [{ id, from, name: (names.get(from) ?? "").slice(0, 120), kind, text: textOf(m, kind, "The customer") }];
}

function toStatus(s: Json): DeliveryStatus[] {
  const status = str(s.status);
  if (!str(s.id) || !STATUSES.has(status)) return [];
  const error = list(s.errors)[0];
  return [{
    id: str(s.id),
    status: status as DeliveryStatus["status"],
    ...(error ? { error: `${error.code ?? ""} ${str(error.title)}`.trim() } : {}),
  }];
}

export async function postText(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  to: string,
  body: string,
): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...(/^\d+$/.test(to) ? { to } : { recipient: to }), // A user ID goes in its own field.
        type: "text",
        text: { body, preview_url: false },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return { ok: false, outcome: "unknown", error: `No answer from provider: ${(error as Error).name}` };
  }
  const reply = obj(await res.json().catch(() => ({})));
  if (res.ok) {
    const id = str(obj(list(reply.messages)[0]).id);
    return id ? { ok: true, id } : { ok: false, outcome: "unknown", error: "Provider sent no message ID" };
  }
  const detail = obj(reply.error);
  const reason = detail.code === 190 ? "The access token has expired or is wrong. Save a new one on the WhatsApp page." : str(detail.message);
  const error = `HTTP ${res.status} ${detail.code ?? ""} ${reason}`.trim().slice(0, 300);
  if (res.status === 429) return { ok: false, outcome: "retry", error };
  return { ok: false, outcome: res.status >= 500 ? "unknown" : "rejected", error };
}
