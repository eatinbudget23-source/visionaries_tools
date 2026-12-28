import { useEffect, useRef, useState } from "react";
import { api, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Resolve, type Ticket, TicketStatus } from "./Tickets.tsx";
import { Action, Confirm, scriptClass, Loading, Page, Tag, when, words } from "../ui.tsx";

interface Row {
  id: string; status: string; ai_paused: boolean; opted_out: boolean; name: string; phone: string; source: string; preview: string | null;
  last_message_at: string; reason: string | null; details: string | null; order_number: string; assigned_to: string | null; intent: string; summary: string;
}
interface Talk {
  conversation: Row;
  messages: { id: string; seq: number; author: string; staff_email: string | null; direction: string; body: string; status: string; error: string | null; created_at: string; knowledge: string[] }[];
  handovers: Ticket[];
}

const SOURCES: Record<string, string> = { meta: "WhatsApp", dialog360: "WhatsApp", demo: "Demo link", widget: "Website chat" };
const who = (row: Row) => row.name || (row.phone ? `+${row.phone}` : "Visitor");

export function Inbox({ business, manager, refresh, item }: PageProps) {
  const [waiting, setWaiting] = useState(false);
  const [open, setOpen] = useState<string | null>(item ?? null);
  useEffect(() => { if (item) setOpen(item); }, [item]);
  const list = useApi<Row[]>(`/businesses/${business}/conversations${waiting ? "?filter=waiting" : ""}`, 8000);
  const changed = () => { void list.reload(); refresh(); };
  return (
    <Page title="Inbox" action={<label className="check"><input type="checkbox" checked={waiting} onChange={(e) => setWaiting(e.target.checked)} /> Only chats that need a person</label>}>
      {!list.data ? <Loading error={list.error} /> : (
        <div className="sheet inbox">
          <div className="threads">
            {list.data.length === 0 && <p className="pad muted">{waiting ? "Nobody is waiting." : "No chats yet. Open the demo link to start one."}</p>}
            {list.data.map((row) => (
              <button key={row.id} className={`thread ${row.status === "waiting" ? "waiting" : ""}`} aria-current={open === row.id || undefined} onClick={() => setOpen(row.id)}>
                <span className="row spread"><b>{who(row)}</b><small>{when(row.last_message_at)}</small></span>
                <div className="preview" dir="auto">{row.preview}</div>
                <span className="row"><State row={row} />{row.reason && <small>{words(row.reason)}</small>}</span>
              </button>
            ))}
          </div>
          {open ? <Conversation key={open} business={business} id={open} manager={manager} changed={changed} closed={() => { setOpen(null); changed(); }} /> : <p className="pad muted">Choose a chat to read it.</p>}
        </div>
      )}
    </Page>
  );
}

function State({ row }: { row: Row }) {
  if (row.opted_out) return <Tag>Wrote STOP</Tag>;
  if (row.status === "human") return <Tag tone="wait">With staff, AI silent</Tag>;
  if (row.status === "waiting") return <Tag tone="wait">{row.ai_paused ? "Needs a person, AI paused" : "Needs a person"}</Tag>;
  if (row.status === "closed") return <Tag>Closed</Tag>;
  return row.ai_paused ? <Tag tone="wait">AI paused</Tag> : <Tag tone="good">AI answering</Tag>;
}

function Conversation({ business, id, manager, changed, closed }: { business: string; id: string; manager: boolean; changed: () => void; closed: () => void }) {
  const path = `/businesses/${business}/conversations/${id}`;
  const { data, error, reload } = useApi<Talk>(path, 5000);
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const last = data?.messages.at(-1)?.seq;
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [last]);
  if (!data) return <div className="pad"><Loading error={error} /></div>;
  const { conversation: c, messages, handovers } = data;
  const act = (name: string, body?: object) => async () => { try { await api("POST", `${path}/${name}`, body); } finally { await reload(); changed(); } };
  const requests = handovers.filter((h) => h.status !== "resolved");
  return (
    <div className="talk">
      <div className="talk-head stack">
        <div className="row spread">
          <div><h2>{who(c)}</h2><small>{SOURCES[c.source] ?? c.source}{c.phone && c.name ? `, +${c.phone}` : ""}{c.order_number && `, order ${c.order_number}`}</small></div>
          <div className="row">
            {c.status !== "human" && !c.opted_out && <Action run={act("take-over")}>Take over</Action>}
            {(c.ai_paused || c.status === "closed") && !c.opted_out && <Action run={act("resume")}>Hand back to AI</Action>}
            {c.status !== "closed" && <Action run={act("close")}>Close</Action>}
            {manager && <Confirm question={c.opted_out ? "Erase this chat and its lead for good? The number and its STOP are kept, so nobody writes to them." : "Erase this chat and its lead for good?"} run={async () => { await api("DELETE", path); closed(); }}>Delete</Confirm>}
          </div>
        </div>
        {requests.map((h) => (
          <div className="notice row spread" key={h.id}>
            <span><b>T-{h.number}, {words(h.reason).toLowerCase()}{h.order_number && `, order ${h.order_number}`}</b> <TicketStatus ticket={h} /> {h.details}{h.handled_by && ` Taken by ${h.handled_by}.`}</span>
            <Resolve business={business} ticket={h} done={async () => { await reload(); changed(); }} />
          </div>
        ))}
        {requests.length > 0 && !c.ai_paused && <small>The AI still answers other questions in this chat. Take over to stop it.</small>}
      </div>
      <div className="talk-log" ref={log}>
        {messages.map((m) => (
          <div key={m.id} className={`bubble ${m.direction} ${m.author}`}>
            <div className={`words ${scriptClass(m.body)}`} dir="auto">{m.body}</div>
            <small>
              {m.author === "customer" ? "" : m.author === "staff" ? `${m.staff_email}, ` : m.author === "ai" ? "AI, " : "Automatic, "}{when(m.created_at)}
              {m.knowledge.length > 0 && `, from: ${m.knowledge.join(", ")}`}
              {["failed", "unconfirmed"].includes(m.status) && <span className="action-error">{m.status === "failed" ? "Not delivered" : "Delivery not confirmed"}</span>}
            </small>
          </div>
        ))}
      </div>
      {c.opted_out ? <p className="pad notice">This customer wrote STOP. Nobody can message them until they write START.</p> : <div className="reply">
        <textarea aria-label="Your reply" dir="auto" placeholder="Write a reply. Sending it pauses the AI for this chat." value={text} onChange={(e) => setText(e.target.value)} />
        <Action className="primary" run={async () => { if (!text.trim()) return; await act("reply", { text })(); setText(""); }}>Send</Action>
      </div>}
    </div>
  );
}
