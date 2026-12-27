import { type Db, isUniqueViolation, type Tx } from "../db.ts";

export interface Job {
  id: string;
  business_id: string;
  conversation_id: string;
  attempts: number;
}

export const MAX_ATTEMPTS = 4;
const LEASE = "3 minutes";

/** Queues a reply. Messages that arrive close together move the same job back, up to 15 seconds. */
export async function enqueueReply(tx: Tx, businessId: string, conversationId: string, delayMs: number): Promise<void> {
  const delay = `${delayMs} milliseconds`;
  await tx`
    insert into studio.jobs as j (business_id, conversation_id, run_after)
    values (${businessId}, ${conversationId}, now() + ${delay}::interval)
    on conflict (conversation_id) where status = 'queued'
    do update set run_after = least(now() + ${delay}::interval, j.created_at + interval '15 seconds')`;
}

/** Takes the next due job. Only one job per conversation runs at a time. */
export async function claimJob(db: Db, conversationId: string | null = null): Promise<Job | null> {
  try {
    return await db.system(async (tx) => {
      const [job] = await tx<Job[]>`
        update studio.jobs set status = 'running', attempts = attempts + 1, locked_until = now() + ${LEASE}::interval
        where id = (
          select j.id from studio.jobs j
          where j.status = 'queued' and j.run_after <= now()
            and (${conversationId}::uuid is null or j.conversation_id = ${conversationId}::uuid)
            and not exists (select 1 from studio.jobs r where r.conversation_id = j.conversation_id and r.status = 'running')
          order by j.run_after limit 1 for update skip locked)
        returning id, business_id, conversation_id, attempts`;
      return job ?? null;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return null; // Another worker took this conversation first.
    throw error;
  }
}

/**
 * Recovers jobs whose worker died. If a reply was already on its way out, nobody knows whether it
 * arrived, so it goes to staff instead of being sent twice.
 */
export async function recoverJobs(db: Db): Promise<void> {
  await db.system(async (tx) => {
    const stale = await tx<(Job & { sending: boolean })[]>`
      select j.id, j.business_id, j.conversation_id, j.attempts,
        exists (select 1 from studio.messages m where m.job_id = j.id and m.status = 'sending') as sending
      from studio.jobs j where j.status = 'running' and j.locked_until < now() for update skip locked`;
    for (const job of stale) {
      if (job.sending) {
        await tx`update studio.messages set status = 'unconfirmed', error = 'Worker stopped while sending' where job_id = ${job.id}`;
        await openHandover(tx, job.business_id, job.conversation_id, "delivery_problem", "A reply may not have been delivered.");
      }
      const [other] = await tx`select 1 from studio.jobs where conversation_id = ${job.conversation_id} and status = 'queued'`;
      const retry = !job.sending && !other && job.attempts < MAX_ATTEMPTS;
      await tx`update studio.jobs set status = ${retry ? "queued" : "failed"}, locked_until = null, last_error = 'Worker stopped' where id = ${job.id}`;
      if (!retry && !other && !job.sending) {
        await openHandover(tx, job.business_id, job.conversation_id, "assistant_problem", "The assistant could not answer.");
      }
    }
  });
}

/** The team should add a fact, but the AI can go on with the rest of the chat, such as collecting contact details. */
export const MISSING_FACT = "unanswered_question";

/** At a limit the AI cannot answer anything, so it stops. Any other request leaves it answering until a person takes over. */
const PAUSES_AI = ["spending_limit", "plan_limit"];

/** Tells the team that a chat needs them. */
export async function openHandover(
  tx: Tx, businessId: string, conversationId: string, reason: string, details = "", orderNumber = "",
): Promise<void> {
  await tx`
    insert into studio.handovers (business_id, conversation_id, reason, details, order_number)
    values (${businessId}, ${conversationId}, ${reason}, ${details.slice(0, 500)}, ${orderNumber})
    on conflict (conversation_id) where status <> 'resolved' do update
      set reason = case when handovers.reason = ${MISSING_FACT} then excluded.reason else handovers.reason end,
        order_number = case when handovers.order_number = '' then excluded.order_number else handovers.order_number end,
        details = case when handovers.reason in (${MISSING_FACT}, excluded.reason) and handovers.order_number in ('', excluded.order_number) then excluded.details
          else left(handovers.details || ' Also: ' || replace(excluded.reason, '_', ' ') || ' ' || excluded.order_number || '. ' || excluded.details, 1000) end
      where excluded.reason <> ${MISSING_FACT} or handovers.reason = ${MISSING_FACT}`;
  await tx`
    update studio.conversations set ai_paused = ai_paused or ${PAUSES_AI.includes(reason)}, status = case when status = 'human' then status else 'waiting' end
    where id = ${conversationId}`;
}
