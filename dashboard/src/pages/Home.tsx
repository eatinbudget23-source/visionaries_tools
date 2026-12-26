import type { Overview } from "../api.ts";
import { Page, Tag, usd, when } from "../ui.tsx";

export function Home({ overview, admin }: { overview: Overview; admin: boolean }) {
  const waiting = overview.businesses.filter((b) => b.waiting > 0);
  return (
    <Page title="Overview" action={admin && <a className="primary" href="#/new">Create agent</a>}
      intro={waiting.length ? undefined : "Nobody is waiting for a person right now."}>
      {waiting.map((b) => (
        <p className="notice" key={b.id}>
          <a href={`#/${b.id}/inbox`}>{b.waiting} {b.waiting === 1 ? "conversation needs" : "conversations need"} a person</a> at {b.name}
        </p>
      ))}
      <div className="sheet scroll">
        <table>
          <thead><tr><th>Agent</th><th>Status</th><th className="num">Chats, 7 days</th><th className="num">Qualified leads</th><th>Knowledge</th><th>Spent this month</th></tr></thead>
          <tbody>
            {overview.businesses.map((b) => {
              const share = b.monthly_limit_usd ? b.spend_usd / b.monthly_limit_usd : 1;
              return (
                <tr key={b.id}>
                  <td><a href={`#/${b.id}/inbox`}><b>{b.name}</b></a><br /><small>{b.ai_model}</small></td>
                  <td>{b.status === "inactive" ? <Tag>Inactive</Tag> : b.ai_paused ? <Tag tone="wait">AI paused</Tag> : <Tag tone="good">Active</Tag>}</td>
                  <td className="num">{b.conversations_7d}</td>
                  <td className="num">{b.qualified_leads}</td>
                  <td><a href={`#/${b.id}/knowledge`}>{b.approved_knowledge} approved</a>{b.pending_knowledge > 0 && <><br /><small>{b.pending_knowledge} waiting for approval</small></>}</td>
                  <td style={{ minWidth: 170 }}>{usd(b.spend_usd)} of {usd(b.monthly_limit_usd)}
                    <div className={`meter ${share > 0.8 ? "high" : ""}`}><i style={{ width: `${Math.min(100, share * 100)}%` }} /></div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted">AI spending across all agents this month: {usd(overview.platform.spend_usd)} of a {usd(overview.platform.limit_usd)} ceiling.</p>
      {overview.errors.length > 0 && (
        <section className="stack">
          <h2>Problems in the last 7 days</h2>
          <div className="sheet scroll"><table><tbody>
            {overview.errors.map((e) => <tr key={e.id}><td>{when(e.created_at)}</td><td>{e.business ?? "All agents"}</td><td>{e.message}</td></tr>)}
          </tbody></table></div>
        </section>
      )}
    </Page>
  );
}
