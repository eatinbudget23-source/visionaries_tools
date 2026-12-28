import type { Tx } from "../db.ts";
import { type Deps, logError } from "../deps.ts";
import type { CheckResult, MessagingProvider, ProviderAccount } from "../messaging/types.ts";
import { teamOf } from "./alerts.ts";
import { loadSecrets } from "./channels.ts";

export interface ChannelRow {
  id: string;
  business_id: string;
  provider: string;
  phone_number_id: string;
  display_number: string;
  waba_id: string;
  app_id: string;
  onboarding: string;
  status: string;
}

export const accountOf = (c: ChannelRow): ProviderAccount => ({
  phoneNumberId: c.phone_number_id, accountId: c.waba_id, appId: c.app_id, coexistence: c.onboarding === "coexistence", active: c.status === "active",
});

/** Warn a day ahead: a token from Meta's API Setup page lasts less than that, and any other one gives time to act. */
const WARN = "24 hours";

/** ok, warning (the token ends soon), error, or unknown. */
export const healthState = (tx: Tx) => tx`
  case when c.health_ok is null then 'unknown'
    when not c.health_ok or c.token_expires_at <= now() then 'error'
    when c.token_expires_at <= now() + ${WARN}::interval then 'warning' else 'ok' end`;

/** Asks the provider about one number and keeps the answer. */
export async function checkChannel(deps: Deps, channel: ChannelRow): Promise<CheckResult> {
  const provider: MessagingProvider = deps.messaging[channel.provider];
  if (!provider.check) return { ok: false, detail: "This provider has no connection check. Send a test message instead." };
  const secrets = await deps.db.tenant(channel.business_id, (tx) => loadSecrets(tx, channel.id, provider));
  if (!secrets.access_token) return { ok: false, detail: "Save the access token first." };
  const result = await provider.check(accountOf(channel), secrets);
  const ends = result.tokenExpiresAt;
  await deps.db.tenant(channel.business_id, (tx) => tx`
    update studio.channels set checked_at = now(), health_ok = ${result.ok}, health_detail = ${result.detail.slice(0, 500)},
      token_expires_at = ${ends instanceof Date ? ends : null}, token_lasts = ${ends === "never"} where id = ${channel.id}`);
  return result;
}

/** Checks each connected number once an hour, and tells the team when one gets worse. */
export async function checkDueChannels(deps: Deps): Promise<void> {
  // Marked as checked first, so two workers never check the same number.
  const due = await deps.db.system((tx) => tx<(ChannelRow & { before: string })[]>`
    with due as (
      select c.*, ${healthState(tx)} as before from studio.channels c
      where status = 'active' and provider = 'meta' and (checked_at is null or checked_at < now() - interval '1 hour') limit 5 for update skip locked)
    update studio.channels c set checked_at = now() from due where c.id = due.id returning due.*`);
  for (const channel of due) {
    try {
      await checkChannel(deps, channel);
      await warnTeam(deps, channel);
    } catch (error) {
      await logError(deps.db, channel.business_id, "health", error);
    }
  }
}

async function warnTeam(deps: Deps, channel: ChannelRow & { before: string }): Promise<void> {
  const [now] = await deps.db.system((tx) => tx<{ state: string; detail: string; ends: Date | null; name: string; client_id: string; alert_emails: string[] }[]>`
    select ${healthState(tx)} as state, c.health_detail as detail, c.token_expires_at as ends, b.name, b.client_id, b.alert_emails
    from studio.channels c join studio.businesses b on b.id = c.business_id where c.id = ${channel.id}`);
  if (!now || now.state === channel.before || !["warning", "error"].includes(now.state)) return;
  const problem = now.state === "warning" ? `The access token ends on ${now.ends!.toUTCString()}. Replies stop then. Save a new token.` : now.detail;
  await logError(deps.db, channel.business_id, "health", `WhatsApp ${channel.display_number || channel.phone_number_id}: ${problem}`);
  const to = now.alert_emails.length ? now.alert_emails : await teamOf(deps, now.client_id);
  if (!deps.sendEmail || !to.length) return;
  await deps.sendEmail({
    to,
    subject: `${now.name}: WhatsApp needs attention`,
    text: `${problem}\n\nOpen the WhatsApp page: ${deps.settings.dashboardUrl}#/${channel.business_id}/integrations`,
  });
}
