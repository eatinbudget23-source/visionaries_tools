import type { DeliveryStatus, InboundMessage, SendResult, WebhookBatch } from "./types.ts";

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
      if (change.field !== "messages") continue;
      const value = obj(change.value);
      const phoneNumberId = str(obj(value.metadata).phone_number_id);
      if (!phoneNumberId) continue;
      const names = new Map(list(value.contacts).map((c) => [str(c.wa_id) || str(c.user_id), str(obj(c.profile).name)]));
      batches.push({
        phoneNumberId,
        messages: list(value.messages).flatMap((m) => toMessage(m, names)),
        statuses: list(value.statuses).flatMap(toStatus),
      });
    }
  }
  return batches;
}

function toMessage(m: Json, names: Map<string, string>): InboundMessage[] {
  const id = str(m.id);
  // Meta leaves the phone number out for some customers with a username, and sends only their user ID.
  const from = str(m.from) || str(m.from_user_id);
  const kind = str(m.type) || "unknown";
  // Reactions and system notices need no answer.
  if (!id || !from || kind === "reaction" || kind === "system") return [];
  const interactive = obj(m.interactive);
  const text =
    str(obj(m.text).body) ||
    str(obj(m.button).text) ||
    str(obj(interactive.button_reply).title) ||
    str(obj(interactive.list_reply).title) ||
    [str(obj(m[kind]).caption), `[The customer sent a ${kind} message, which the assistant cannot open]`]
      .filter(Boolean)
      .join("\n");
  return [{ id, from, name: (names.get(from) ?? "").slice(0, 120), kind, text: text.slice(0, 4096) }];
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
