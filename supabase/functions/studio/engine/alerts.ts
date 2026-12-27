import { type Deps, logError } from "../deps.ts";
import { ticketName } from "./tickets.ts";

interface Request {
  business_id: string;
  number: number;
  reason: string;
  order_number: string;
  name: string;
  client_id: string;
  alert_emails: string[];
}

/** Emails the team once about each new request. The email leaves out what the customer wrote and who they are. */
export async function alertTeam(deps: Deps): Promise<void> {
  const requests = await deps.db.system((tx) => tx<Request[]>`
    update studio.handovers h set alerted_at = now() from studio.businesses b
    where b.id = h.business_id and h.alerted_at is null and h.status <> 'resolved'
    returning h.business_id, h.number, h.reason, h.order_number, b.name, b.client_id, b.alert_emails`);
  if (!deps.sendEmail) return;
  for (const r of requests) {
    try {
      const to = r.alert_emails.length ? r.alert_emails : await teamOf(deps, r.client_id);
      const reason = r.reason.replaceAll("_", " ");
      if (to.length) {
        await deps.sendEmail({
          to,
          subject: `${r.name}: a customer needs your team (${reason}, ${ticketName(r.number)})`,
          text: `A customer is waiting for your team.\n\nTicket: ${ticketName(r.number)}\nAgent: ${r.name}\nReason: ${reason}${r.order_number && `\nOrder number: ${r.order_number}`}\n\nOpen the tickets: ${deps.settings.dashboardUrl}#/${r.business_id}/tickets`,
        });
      }
    } catch (error) {
      await logError(deps.db, r.business_id, "alert", error);
    }
  }
}

/** The client's own people, or the platform admins if the client has none. */
export async function teamOf(deps: Deps, clientId: string): Promise<string[]> {
  const rows = await deps.db.system((tx) => tx<{ email: string }[]>`
    with team as (select s.email from studio.members m join studio.staff s on s.email = m.email where m.client_id = ${clientId} and s.active)
    select email from team union select email from studio.staff where role = 'admin' and active and not exists (select 1 from team) limit 10`);
  return rows.map((row) => row.email);
}
