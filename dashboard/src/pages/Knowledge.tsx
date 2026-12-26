import { useState } from "react";
import { api, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Action, Field, Form, Loading, Page, Tag, words } from "../ui.tsx";

interface Entry { id: string; topic: string; title: string; content: string; source: string; status: string; approved_by: string | null; approved_at: string | null }
const TOPICS = ["general", "ordering", "delivery", "payment", "pricing", "cancellation", "refunds", "registration", "commission", "payouts", "support", "products", "services", "appointments", "hours", "policies"];
const LABELS: Record<string, [string, "" | "good" | "wait"]> = {
  pending: ["Waiting for approval", "wait"], draft: ["Draft", ""], approved: ["Approved", "good"], archived: ["Archived", ""],
};

export function Knowledge({ business, admin, manager, refresh }: PageProps) {
  const path = `/businesses/${business}/knowledge`;
  const { data, error, reload } = useApi<Entry[]>(path);
  const [editing, setEditing] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const done = async () => { setEditing(null); await reload(); refresh(); };
  const form = (entry?: Entry) => (
    <Form label={entry ? "Save changes" : "Add entry"} onCancel={() => setEditing(null)} submit={async (values) => {
      await (entry ? api("PATCH", `${path}/${entry.id}`, values) : api("POST", path, values));
      await done();
    }}>
      <div className="two">
        <Field label="Title"><input name="title" defaultValue={entry?.title} maxLength={200} required /></Field>
        <Field label="Topic"><select name="topic" defaultValue={entry?.topic}>{TOPICS.map((t) => <option key={t} value={t}>{words(t)}</option>)}</select></Field>
      </div>
      <Field label="What the assistant may say" hint={entry?.status === "approved" ? "Saving a change sends this entry back for approval." : undefined}>
        <textarea name="content" defaultValue={entry?.content} maxLength={4000} dir="auto" required />
      </Field>
      <Field label="Where this comes from"><input name="source" defaultValue={entry?.source} maxLength={500} /></Field>
    </Form>
  );
  return (
    <Page title="Knowledge" intro="The assistant states facts only from approved entries. Anything else goes to a person."
      action={editing !== "new" && <button className="primary" onClick={() => setEditing("new")}>Add entry</button>}>
      {editing === "new" && <div className="sheet pad">{form()}</div>}
      {!data ? <Loading error={error} /> : (
        <>
          <div className="row">
            {["", ...Object.keys(LABELS)].map((key) => (
              <button key={key} aria-pressed={filter === key} className={filter === key ? "primary" : ""} onClick={() => setFilter(key)}>
                {key ? LABELS[key][0] : "All"} {key ? data.filter((e) => e.status === key).length : data.length}
              </button>
            ))}
          </div>
          <div className="sheet">
            {data.length === 0 && <p className="pad muted">No entries yet. Add the first fact the assistant may use.</p>}
            {data.filter((e) => !filter || e.status === filter).map((entry) => (
              <article className="entry" key={entry.id}>
                {editing === entry.id ? form(entry) : (
                  <>
                    <div className="row"><h2>{entry.title}</h2><Tag tone={LABELS[entry.status][1]}>{LABELS[entry.status][0]}</Tag><small>{words(entry.topic)}</small></div>
                    <p dir="auto">{entry.content}</p>
                    <small>{entry.source}{entry.approved_by && ` Approved by ${entry.approved_by}.`}</small>
                    {manager && (
                      <div className="row">
                        {admin && ["pending", "draft"].includes(entry.status) && <Action className="primary" run={async () => {
                          await api("POST", `${path}/${entry.id}/approve`, { title: entry.title, content: entry.content });
                          await done();
                        }}>Approve</Action>}
                        <button onClick={() => setEditing(entry.id)}>Edit</button>
                        {entry.status === "archived"
                          ? <Action run={async () => { await api("PATCH", `${path}/${entry.id}`, { status: "pending" }); await done(); }}>Restore</Action>
                          : <Action run={async () => { await api("PATCH", `${path}/${entry.id}`, { status: "archived" }); await done(); }}>Archive</Action>}
                      </div>
                    )}
                  </>
                )}
              </article>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
