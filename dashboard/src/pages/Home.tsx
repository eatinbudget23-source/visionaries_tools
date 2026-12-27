import type { Overview } from "../api.ts";
import { Page, Tag, usd } from "../ui.tsx";

export function Home({ overview, admin }: { overview: Overview; admin: boolean }) {
  const waiting = overview.businesses.filter((b) => b.waiting > 0);
  return (
    <Page title="Overview" action={admin && <div className="row"><a href="#/new">Create agent</a><a className="primary" href="#/new-client">Set up a client</a></div>}
      intro={waiting.length ? undefined : "Nobody is waiting for a person right now."}>
      {waiting.map((b) => (
        <p className="notice" key={b.id}>
          <a href={`#/${b.id}/tickets`}>{b.open_requests} {b.open_requests === 1 ? "ticket is" : "tickets are"} not resolved</a> at {b.name}
        </p>
      ))}
      {overview.businesses.filter((b) => b.whatsapp_problems > 0).map((b) => (
        <p className="notice bad" key={b.id}><a href={`#/${b.id}/integrations`}>The WhatsApp connection needs attention</a> at {b.name}</p>
      ))}
      <div className="sheet scroll">
        <table>
          <thead><tr><th>Agent</th><th>Client</th><th>Status</th><th className="num">Chats, 7 days</th><th className="num">Qualified leads</th><th>Knowledge</th><th>Spent this month</th></tr></thead>
          <tbody>
            {overview.businesses.map((b) => {
              const share = b.monthly_limit_usd ? b.spend_usd / b.monthly_limit_usd : 1;
              return (
                <tr key={b.id}>
                  <td><a href={`#/${b.id}/inbox`}><b>{b.name}</b></a><br /><small>{b.ai_model}</small></td>
                  <td>{b.client}</td>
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
      {overview.businesses.length === 0 && <p className="muted">You have no agents yet.</p>}
      {overview.platform && <p className="muted">AI spending across all agents this month: {usd(overview.platform.spend_usd)} of a {usd(overview.platform.limit_usd)} ceiling.</p>}
    </Page>
  );
}
