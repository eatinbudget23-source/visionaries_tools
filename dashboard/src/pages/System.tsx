import { useApi } from "../api.ts";
import { Loading, Page, Tag, when, words } from "../ui.tsx";

interface SystemData {
  checks: { ai_keys: { anthropic: boolean; openai: boolean }; email_alerts: boolean; whatsapp_production: boolean; late_replies: number; failed_replies: number; undelivered: number; active_channels: number; channel_problems: number };
  errors: { id: number; source: string; message: string; created_at: string; business: string | null }[];
  activity: { id: number; actor: string; action: string; subject: string; created_at: string; business: string | null }[];
}

export function System() {
  const { data, error } = useApi<SystemData>("/system", 30_000);
  if (!data) return <Page title="System health"><Loading error={error} /></Page>;
  const { checks: c } = data;
  const rows: [string, boolean | null, string][] = [
    ["OpenAI key", c.ai_keys.openai, c.ai_keys.openai ? "Saved" : "Not set. OpenAI agents send every chat to a person."],
    ["Anthropic key", c.ai_keys.anthropic || null, c.ai_keys.anthropic ? "Saved" : "Not set. Needed only for agents that use Anthropic."],
    ["Email alerts for the team", c.email_alerts || null, c.email_alerts ? "On" : "Not set up. New requests show in the dashboard only."],
    ["Waiting replies", c.late_replies === 0, c.late_replies ? `${c.late_replies} replies are more than 5 minutes late` : "None are late"],
    ["Failed replies, 24 hours", c.failed_replies === 0, String(c.failed_replies)],
    ["WhatsApp messages not delivered, 24 hours", c.undelivered === 0, String(c.undelivered)],
    ["WhatsApp connections", c.active_channels ? c.channel_problems === 0 : null, c.channel_problems ? `${c.channel_problems} of ${c.active_channels} need attention. Open the agent's WhatsApp page.` : `${c.active_channels} switched on`],
    ["Real WhatsApp numbers", null, c.whatsapp_production ? "Allowed" : "Blocked until Meta's approvals are in place"],
  ];
  return (
    <Page title="System health">
      <div className="sheet scroll"><table><tbody>
        {rows.map(([name, ok, text]) => <tr key={name}><td>{name}</td><td>{ok === null ? <Tag>Info</Tag> : ok ? <Tag tone="good">OK</Tag> : <Tag tone="bad">Check</Tag>}</td><td>{text}</td></tr>)}
      </tbody></table></div>
      <h2>Errors in the last 7 days</h2>
      <div className="sheet scroll">
        {data.errors.length === 0 ? <p className="pad muted">No errors.</p> : <table><tbody>
          {data.errors.map((e) => <tr key={e.id}><td>{when(e.created_at)}</td><td>{e.business ?? "All agents"}</td><td>{e.message}</td></tr>)}
        </tbody></table>}
      </div>
      <h2>Recent activity</h2>
      <div className="sheet scroll">
        {data.activity.length === 0 ? <p className="pad muted">No changes yet.</p> : <table><tbody>
          {data.activity.map((a) => <tr key={a.id}><td>{when(a.created_at)}</td><td>{a.actor}</td><td>{words(a.action.replace(".", " "))}</td><td>{a.business}</td><td>{a.subject}</td></tr>)}
        </tbody></table>}
      </div>
    </Page>
  );
}
