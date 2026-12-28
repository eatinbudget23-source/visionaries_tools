import { useState } from "react";
import { api, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Action, Field, Form, Loading, Page, Tag, when, words } from "../ui.tsx";

export interface Ticket {
  id: string; number: number; reason: string; details: string; order_number: string; status: "open" | "taken" | "resolved";
  handled_by: string | null; resolution: string; created_at: string; resolved_at: string | null;
}
interface Row extends Ticket { conversation_id: string; name: string; phone: string }
interface Data { tickets: Row[]; counts: { open: number; taken: number; resolved_30d: number; usual_minutes: number | null } }

const STATUS = { open: ["Waiting", "wait"], taken: ["In progress", ""], resolved: ["Resolved", "good"] } as const;
export const TicketStatus = ({ ticket }: { ticket: Ticket }) => <Tag tone={STATUS[ticket.status][1]}>{STATUS[ticket.status][0]}</Tag>;

const span = (minutes: number) => minutes < 60 ? `${Math.max(1, minutes)} min` : minutes < 2880 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
const age = (iso: string) => span(Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000)));

/** Resolves a ticket, with an optional note for the customer. */
export function Resolve({ business, ticket, done }: { business: string; ticket: Ticket; done: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  if (!open) return <><button type="button" onClick={() => setOpen(true)}>Resolve</button>{problem && <span className="action-error" role="alert">{problem}</span>}</>;
  return (
    <div className="resolve">
      <Form label={`Resolve T-${ticket.number}`} onCancel={() => setOpen(false)} submit={async ({ note, tell }) => {
        const result = await api("POST", `/businesses/${business}/tickets/${ticket.id}/resolve`, { note, tell: tell === "on" });
        setProblem(result.problem);
        setOpen(false);
        await done();
      }}>
        <Field label="What was done" hint="Sent to the customer too, if the box below is ticked."><textarea name="note" maxLength={1000} dir="auto" /></Field>
        <label className="check"><input type="checkbox" name="tell" defaultChecked={ticket.reason !== "unanswered_question"} /> Tell the customer that it is resolved</label>
      </Form>
    </div>
  );
}

export function Tickets({ business, refresh }: PageProps) {
  const [show, setShow] = useState("open");
  const [search, setSearch] = useState("");
  const { data, error, reload } = useApi<Data>(`/businesses/${business}/tickets?show=${show}`, 10_000);
  const changed = async () => { await reload(); refresh(); };
  const wanted = search.trim().toLowerCase();
  const rows = data?.tickets.filter((t) => !wanted || [`t-${t.number}`, t.order_number, t.name, t.phone, t.details].some((v) => v.toLowerCase().includes(wanted)));
  return (
    <Page title="Tickets" intro="Everything customers need from your team. The AI goes on answering other questions meanwhile.">
      {data && <p>{data.counts.open} waiting, {data.counts.taken} in progress, {data.counts.resolved_30d} resolved in 30 days{data.counts.usual_minutes !== null && `, usually within ${span(data.counts.usual_minutes)}`}</p>}
      <div className="row">
        {[["open", "Not resolved"], ["resolved", "Resolved"], ["all", "All"]].map(([key, label]) => <button key={key} aria-pressed={show === key} className={show === key ? "primary" : ""} onClick={() => setShow(key)}>{label}</button>)}
        <input className="search" type="search" aria-label="Search tickets" placeholder="Ticket, order, name or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {!rows ? <Loading error={error} /> : (
        <div className="sheet">
          {rows.length === 0 && <p className="pad muted">{wanted ? "No ticket matches." : show === "open" ? "Nothing is waiting for your team." : "No tickets yet."}</p>}
          {rows.map((t) => (
            <article className="entry" key={t.id}>
              <div className="row spread">
                <div className="row"><h2>T-{t.number}</h2><TicketStatus ticket={t} /><b>{words(t.reason)}{t.order_number && `, order ${t.order_number}`}</b></div>
                <small>{t.status === "resolved" ? `Resolved ${when(t.resolved_at!)}` : `Waiting for ${age(t.created_at)}`}</small>
              </div>
              <p dir="auto">{t.details}</p>
              {t.resolution && <p dir="auto"><b>What was done:</b> {t.resolution}</p>}
              <small>{t.name || (t.phone ? `+${t.phone}` : "Visitor")}, opened {when(t.created_at)}{t.handled_by && `, handled by ${t.handled_by}`}</small>
              <div className="row">
                <a href={`#/${business}/inbox/${t.conversation_id}`}>Open chat</a>
                {t.status === "resolved"
                  ? <Action run={async () => { await api("POST", `/businesses/${business}/tickets/${t.id}/reopen`); await changed(); }}>Reopen</Action>
                  : <Resolve business={business} ticket={t} done={changed} />}
              </div>
            </article>
          ))}
        </div>
      )}
    </Page>
  );
}
