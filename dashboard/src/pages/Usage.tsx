import { type Business, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Loading, Page, usd } from "../ui.tsx";

interface UsageData {
  months: { month: string; kind: "ai" | "message"; provider: string; model: string; events: number; input_tokens: number; output_tokens: number; cost_usd: number }[];
  days: { day: string; cost_usd: number }[];
  rates: { provider: string; usd_per_reply: number; free_per_month: number; verified_on: string; source_url: string; note: string }[];
}
const n = (value: number) => value.toLocaleString("en-US");

export function Usage({ business }: PageProps) {
  const { data, error } = useApi<UsageData>(`/businesses/${business}/usage`);
  const settings = useApi<Business>(`/businesses/${business}`);
  if (!data || !settings.data) return <Page title="Usage and cost"><Loading error={error || settings.error} /></Page>;
  const now = new Date().toISOString().slice(0, 7);
  const month = data.months.filter((m) => m.month === now).reduce((sum, m) => sum + m.cost_usd, 0);
  const limit = settings.data.monthly_limit_usd;
  const top = Math.max(...data.days.map((d) => d.cost_usd));
  return (
    <Page title="Usage and cost" intro="Estimates from published prices. Provider invoices are the final word.">
      <div className="sheet pad stack">
        <h2>{usd(month)} spent this month, limit {usd(limit)}</h2>
        <div className={`meter ${month > limit * 0.8 ? "high" : ""}`}><i style={{ width: `${limit ? Math.min(100, (month / limit) * 100) : 100}%` }} /></div>
      </div>
      <div className="sheet pad stack">
        <h2>Cost per day, last 30 days</h2>
        {top === 0 ? <p className="muted">Nothing spent yet.</p> : (
          <>
            <div className="bars" role="img" aria-label={`Daily cost for 30 days. The highest day cost ${usd(top)}.`}>
              {data.days.map((d) => <i key={d.day} title={`${d.day}: ${usd(d.cost_usd)}`} style={{ height: `${(d.cost_usd / top) * 100}%` }} />)}
            </div>
            <div className="row spread"><small>{data.days[0].day}</small><small>Highest day {usd(top)}</small><small>{data.days.at(-1)!.day}</small></div>
          </>
        )}
      </div>
      <div className="sheet scroll">
        <table>
          <thead><tr><th>Month</th><th>What</th><th className="num">Count</th><th className="num">Tokens read</th><th className="num">Tokens written</th><th className="num">Cost</th></tr></thead>
          <tbody>
            {data.months.length === 0 && <tr><td colSpan={6} className="muted">No usage yet.</td></tr>}
            {data.months.map((m) => (
              <tr key={`${m.month}${m.kind}${m.provider}${m.model}`}>
                <td>{m.month}</td><td>{m.kind === "ai" ? m.model : `WhatsApp replies (${m.provider})`}</td><td className="num">{n(m.events)}</td>
                <td className="num">{m.kind === "ai" ? n(m.input_tokens) : ""}</td><td className="num">{m.kind === "ai" ? n(m.output_tokens) : ""}</td><td className="num">{usd(m.cost_usd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="stack">
        <h2>WhatsApp prices used</h2>
        {data.rates.map((r) => <p key={r.provider}>{r.provider === "meta" ? "Meta" : "360dialog"}: ${r.usd_per_reply} per reply after {n(r.free_per_month)} free each month. <span className="muted">{r.note} Checked {r.verified_on}.</span> <a href={r.source_url} target="_blank" rel="noopener">Source</a></p>)}
      </div>
    </Page>
  );
}
