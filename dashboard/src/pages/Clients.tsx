import { useState } from "react";
import { api, useApi } from "../api.ts";
import { Action, Field, Form, Loading, Page, Tag } from "../ui.tsx";
import { People, type Person } from "./Team.tsx";

interface Plan { id: string; name: string; max_agents: number; monthly_replies: number; price: string }
export interface ClientList {
  clients: { id: string; name: string; plan_id: string; status: "active" | "inactive"; agents: number; replies: number; people: Person[] }[];
  plans: Plan[];
}
const n = (value: number) => value.toLocaleString("en-US");

function PlanForm({ plan, done, cancel }: { plan?: Plan; done: () => Promise<void>; cancel: () => void }) {
  return (
    <Form label={plan ? "Save plan" : "Add plan"} onCancel={cancel} submit={async (v) => {
      const id = plan?.id ?? v.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-$/g, "").slice(0, 40);
      await api("PUT", "/plans", { id, name: v.name, max_agents: Number(v.max_agents), monthly_replies: Number(v.monthly_replies), price: v.price });
      await done();
    }}>
      <div className="two">
        <Field label="Plan name"><input name="name" defaultValue={plan?.name} maxLength={80} required /></Field>
        <Field label="Agents"><input name="max_agents" type="number" min="1" max="1000" defaultValue={plan?.max_agents ?? 1} required /></Field>
        <Field label="AI replies per month" hint="Shared by all the client's agents. After that, chats go to a person."><input name="monthly_replies" type="number" min="0" defaultValue={plan?.monthly_replies ?? 1000} required /></Field>
        <Field label="Price" hint="A note for you. Nothing is charged automatically."><input name="price" defaultValue={plan?.price} maxLength={80} /></Field>
      </div>
    </Form>
  );
}

export function Clients({ refresh }: { refresh: () => void }) {
  const { data, error, reload } = useApi<ClientList>("/clients");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  const done = async () => { setAdding(false); setPlan(null); await reload(); refresh(); };
  const planOptions = data?.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>);
  return (
    <Page title="Clients and plans" intro="A client is one customer. Each client can own several agents and sees only those."
      action={!adding && <div className="row"><button onClick={() => setAdding(true)}>Add client only</button><a className="primary" href="#/new-client">Set up a client</a></div>}>
      {adding && (
        <div className="sheet pad">
          <Form label="Add client" onCancel={() => setAdding(false)} submit={async ({ name, plan_id }) => { await api("POST", "/clients", { name, plan_id }); await done(); }}>
            <div className="two">
              <Field label="Client name"><input name="name" maxLength={120} required /></Field>
              <Field label="Plan"><select name="plan_id">{planOptions}</select></Field>
            </div>
          </Form>
        </div>
      )}
      {!data ? <Loading error={error} /> : (
        <>
          <div className="sheet">
            {data.clients.map((c) => {
              const current = data.plans.find((p) => p.id === c.plan_id)!;
              return (
                <article className="entry" key={c.id}>
                  <div className="row"><h2>{c.name}</h2>{c.status === "active" ? <Tag tone="good">Active</Tag> : <Tag>Inactive</Tag>}</div>
                  <p>{c.agents} of {current.max_agents} agents, {n(c.replies)} of {n(current.monthly_replies)} AI replies this month, {c.people.length} {c.people.length === 1 ? "person" : "people"}</p>
                  <div className="row">
                    <label className="row">Plan <select style={{ width: "auto" }} value={c.plan_id} onChange={async (e) => { await api("PATCH", `/clients/${c.id}`, { plan_id: e.target.value }); await done(); }}>{planOptions}</select></label>
                    <button aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>People and access</button>
                    <Action run={async () => { await api("PATCH", `/clients/${c.id}`, { status: c.status === "active" ? "inactive" : "active" }); await done(); }}>{c.status === "active" ? "Deactivate client" : "Activate client"}</Action>
                  </div>
                  {open === c.id && <People path={`/clients/${c.id}/people`} people={c.people} mayAddManagers reload={reload} />}
                </article>
              );
            })}
          </div>
          <div className="page-head"><h2>Plans</h2>{plan !== "new" && <button onClick={() => setPlan("new")}>Add plan</button>}</div>
          {plan === "new" && <div className="sheet pad"><PlanForm done={done} cancel={() => setPlan(null)} /></div>}
          <div className="sheet">
            {data.plans.map((p) => (
              <article className="entry" key={p.id}>
                {plan === p.id ? <PlanForm plan={p} done={done} cancel={() => setPlan(null)} /> : (
                  <div className="row spread"><span><b>{p.name}</b>: {p.max_agents} agents, {n(p.monthly_replies)} AI replies a month{p.price && `, ${p.price}`}</span><button onClick={() => setPlan(p.id)}>Edit</button></div>
                )}
              </article>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
