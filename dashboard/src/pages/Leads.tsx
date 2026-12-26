import { api, type Business, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Loading, Page, when, words } from "../ui.tsx";

interface Lead { id: string; kind: string; data: Record<string, string>; status: string; created_at: string }
const STATUSES = ["collecting", "qualified", "contacted", "closed"];

export function Leads({ business, refresh }: PageProps) {
  const leads = useApi<Lead[]>(`/businesses/${business}/leads`, 20_000);
  const settings = useApi<Business>(`/businesses/${business}`);
  if (!leads.data || !settings.data) return <Page title="Leads"><Loading error={leads.error || settings.error} /></Page>;
  const fields = settings.data.lead_fields;
  return (
    <Page title="Leads" intro="A lead becomes qualified when every required detail has been collected.">
      {leads.data.length === 0 ? <p className="sheet pad muted">No leads yet. They appear when someone gives their details in a chat.</p> : (
        <div className="sheet scroll">
          <table>
            <thead><tr><th>Status</th><th>Type</th>{fields.map((f) => <th key={f.key}>{f.label}</th>)}<th>Started</th></tr></thead>
            <tbody>
              {leads.data.map((lead) => (
                <tr key={lead.id}>
                  <td><select aria-label="Lead status" style={{ minWidth: 125 }} value={lead.status} onChange={async (e) => {
                    await api("PATCH", `/businesses/${business}/leads/${lead.id}`, { status: e.target.value });
                    await leads.reload();
                    refresh();
                  }}>{STATUSES.map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></td>
                  <td>{words(lead.kind)}</td>
                  {fields.map((f) => <td key={f.key} dir="auto">{lead.data[f.key] ?? <span className="muted">Missing</span>}</td>)}
                  <td style={{ whiteSpace: "nowrap" }}>{when(lead.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}
