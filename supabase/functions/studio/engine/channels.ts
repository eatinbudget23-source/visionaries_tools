import type { Tx } from "../db.ts";
import type { MessagingProvider, Secrets, SendResult } from "../messaging/types.ts";

export async function loadSecrets(tx: Tx, channelId: string, provider: MessagingProvider): Promise<Secrets> {
  const secrets: Secrets = {};
  for (const kind of provider.requiredSecrets) {
    const [row] = await tx<{ value: string | null }[]>`select studio.get_channel_secret(${channelId}, ${kind}) as value`;
    if (row.value) secrets[kind] = row.value;
  }
  return secrets;
}

export async function recordSend(tx: Tx, messageId: string, result: SendResult): Promise<void> {
  if (result.ok) {
    // A delivery update can arrive before this line runs, so never move the status backwards.
    await tx`update studio.messages set provider_message_id = ${result.id}, status = 'sent', error = null where id = ${messageId}`;
  } else {
    const status = result.outcome === "unknown" ? "unconfirmed" : result.outcome === "retry" ? "sending" : "failed";
    await tx`update studio.messages set status = ${status}, error = ${result.error} where id = ${messageId}`;
  }
}

/** Records the provider's charge for one WhatsApp reply, after the monthly free allowance. */
export async function recordMessageCost(tx: Tx, businessId: string, conversationId: string, channelId: string, provider: string): Promise<void> {
  await tx`
    insert into studio.usage_events (business_id, conversation_id, kind, provider, cost_usd)
    select ${businessId}, ${conversationId}, 'message', r.provider,
      case when (
        select count(*) from studio.messages m join studio.conversations c on c.id = m.conversation_id
        where c.channel_id = ${channelId} and m.direction = 'out' and m.status in ('sent', 'delivered', 'read')
          and m.created_at >= date_trunc('month', now())
      ) > r.free_per_month then r.usd_per_reply else 0 end
    from studio.messaging_rates r where r.provider = ${provider}`;
}
