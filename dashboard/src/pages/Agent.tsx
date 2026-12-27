import { type ReactNode, useState } from "react";
import { api, type Business, type Models, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import type { ClientList } from "./Clients.tsx";
import { Action, Field, Form, Loading, Page } from "../ui.tsx";

function ModelFields({ models, business }: { models: Models; business?: Business }) {
  const current = business ? `${business.ai_provider}/${business.ai_model}` : `${models.models[0].provider}/${models.models[0].model}`;
  const [choice, setChoice] = useState(current);
  const model = models.models.find((m) => `${m.provider}/${m.model}` === choice);
  return (
    <>
      <Field label="AI model" hint={model && `$${model.input_usd} per million tokens read, $${model.output_usd} per million written. Price checked ${model.verified_on}.`}>
        <select name="model" value={choice} onChange={(e) => setChoice(e.target.value)}>
          {models.models.map((m) => <option key={m.model} value={`${m.provider}/${m.model}`}>{m.label}</option>)}
        </select>
      </Field>
      {model && !models.keys[model.provider] && <p className="notice">No API key is set for this provider yet, so every chat goes to a person.</p>}
    </>
  );
}
const splitModel = (value: string) => { const [ai_provider, ai_model] = value.split("/"); return { ai_provider, ai_model }; };

export function NewAgent({ done }: { done: (id: string) => Promise<void> }) {
  const { data, error } = useApi<Models>("/models");
  const clients = useApi<ClientList>("/clients");
  return (
    <Page title="Create agent" intro="A new agent starts with no knowledge. Add and approve facts before you share it.">
      {!data || !clients.data ? <Loading error={error || clients.error} /> : (
        <div className="sheet pad">
          <Form label="Create agent" submit={async ({ name, description, model, client_id }) => {
            const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
            const { id } = await api("POST", "/businesses", {
              name, slug, description, client_id, ...splitModel(model),
              intents: [
                { key: "general", description: "Any question about the business" },
                { key: "sales", description: "Someone interested in a product or service" },
                { key: "appointment", description: "Someone who wants a booking or a call" },
                { key: "support", description: "An existing customer who needs help" },
              ],
              lead_fields: [{ key: "name", label: "Full name", required: true }, { key: "phone", label: "Phone number", required: true }],
            });
            await done(id);
          }}>
            <Field label="Client" hint="Add a new client under Clients and plans.">
              <select name="client_id">{clients.data.clients.filter((c) => c.status === "active").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </Field>
            <Field label="Agent name" hint="Customers see this name."><input name="name" maxLength={120} required /></Field>
            <Field label="What the business does" hint="The agent reads this. Keep prices and policies in Knowledge."><textarea name="description" maxLength={2000} /></Field>
            <ModelFields models={data} />
          </Form>
        </div>
      )}
    </Page>
  );
}

type Item = Record<string, string | boolean>;
function Rows({ legend, items, set, columns, blank, flag }: { legend: string; items: Item[]; set: (items: Item[]) => void; columns: [string, string][]; blank: Item; flag?: [string, string] }): ReactNode {
  const change = (index: number, key: string, value: string | boolean) => set(items.map((item, i) => (i === index ? { ...item, [key]: value } : item)));
  return (
    <fieldset>
      <legend>{legend}</legend>
      {items.map((item, i) => (
        <div className="line" key={i}>
          {columns.map(([key, label]) => <input key={key} aria-label={label} placeholder={label} value={String(item[key])} onChange={(e) => change(i, key, e.target.value)} required />)}
          {flag ? <label className="check"><input type="checkbox" checked={!!item[flag[0]]} onChange={(e) => change(i, flag[0], e.target.checked)} /> {flag[1]}</label> : <span />}
          <button type="button" onClick={() => set(items.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" onClick={() => set([...items, blank])}>Add</button>
    </fieldset>
  );
}

export function Agent({ business, admin, manager, refresh }: PageProps) {
  const { data, error, reload } = useApi<Business>(`/businesses/${business}`);
  const models = useApi<Models>("/models");
  if (!data || !models.data) return <Page title="Agent settings"><Loading error={error || models.error} /></Page>;
  return <Settings key={data.id} data={data} models={models.data} admin={admin} manager={manager} reload={async () => { await reload(); refresh(); }} />;
}

function Settings({ data, models, admin, manager, reload }: { data: Business; models: Models; admin: boolean; manager: boolean; reload: () => Promise<void> }) {
  const [intents, setIntents] = useState<Item[]>(data.intents);
  const [fields, setFields] = useState<Item[]>(data.lead_fields);
  const [links, setLinks] = useState<Item[]>(data.links);
  const patch = async (body: object) => { await api("PATCH", `/businesses/${data.id}`, body); await reload(); };
  return (
    <Page title="Agent settings" intro={manager ? undefined : "Only a manager can change these."}
      action={manager && (
        <div className="row">
          <Action run={() => patch({ ai_paused: !data.ai_paused })}>{data.ai_paused ? "Resume AI" : "Pause AI"}</Action>
          {admin && <Action run={() => patch({ status: data.status === "active" ? "inactive" : "active" })}>{data.status === "active" ? "Deactivate agent" : "Activate agent"}</Action>}
        </div>
      )}>
      {data.status === "inactive" && <p className="notice">This agent is inactive. Its chats and links do not work.</p>}
      {data.ai_paused && <p className="notice">AI is paused for every chat. New messages wait for staff.</p>}
      <fieldset disabled={!manager} className="sheet pad">
        <Form label="Save changes" submit={(v) => patch({
          name: v.name, description: v.description, tone: v.tone, greeting: v.greeting, retention_days: Number(v.retention_days),
          resume_after_minutes: v.resume_after_minutes ? Number(v.resume_after_minutes) : null,
          alert_emails: v.alert_emails.split(/[\s,;]+/).filter(Boolean),
          ...(admin ? { ...splitModel(v.model), ai_effort: v.ai_effort, monthly_limit_usd: Number(v.monthly_limit_usd) } : {}), intents, lead_fields: fields, links,
        })}>
          <Field label="Agent name"><input name="name" defaultValue={data.name} maxLength={120} required /></Field>
          <Field label="What the business does" hint="Keep prices and policies in Knowledge, where they need approval."><textarea name="description" defaultValue={data.description} maxLength={2000} /></Field>
          <div className="two">
            <Field label="Greeting"><textarea name="greeting" defaultValue={data.greeting} maxLength={500} dir="auto" /></Field>
            <Field label="Tone"><textarea name="tone" defaultValue={data.tone} maxLength={500} /></Field>
          </div>
          <div className="two">
            <Field label="Give a chat back to the AI after staff are inactive for" hint="The AI then answers what the customer wrote meanwhile. Requests for the team stay open.">
              <select name="resume_after_minutes" defaultValue={data.resume_after_minutes ?? ""}>
                {[...new Set([null, 15, 30, 60, 120, 240, 480, 1440, data.resume_after_minutes])].map((m) => <option key={m ?? 0} value={m ?? ""}>{m === null ? "Never, staff do it" : m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`}</option>)}
              </select>
            </Field>
            <Field label="Email alerts for new requests to" hint="Separate addresses with commas. Leave empty to email everyone on this client's team.">
              <textarea name="alert_emails" defaultValue={data.alert_emails.join(", ")} />
            </Field>
          </div>
          <Field label="Keep chats for this many days" hint="Older chats, their messages and leads are deleted every night."><input name="retention_days" type="number" min="7" max="3650" defaultValue={data.retention_days} required /></Field>
          {admin && <div className="two">
            <div className="stack"><ModelFields models={models} business={data} /></div>
            <Field label="Thinking effort" hint="Higher effort follows instructions better and costs more.">
              <select name="ai_effort" defaultValue={data.ai_effort}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
            </Field>
            <Field label="Monthly spending limit in USD" hint="At the limit the AI stops and new chats go to staff."><input name="monthly_limit_usd" type="number" min="0" max="1000" step="0.5" defaultValue={data.monthly_limit_usd} required /></Field>
          </div>}
          <Rows legend="Why customers write" items={intents} set={setIntents} blank={{ key: "", description: "" }} columns={[["key", "short_name"], ["description", "Description"]]} />
          <Rows legend="Details to collect for a lead" items={fields} set={setFields} blank={{ key: "", label: "", required: true }} columns={[["key", "short_name"], ["label", "Label"]]} flag={["required", "Required"]} />
          <Rows legend="Links the agent may share" items={links} set={setLinks} blank={{ label: "", url: "" }} columns={[["label", "Label"], ["url", "https://"]]} />
        </Form>
      </fieldset>
    </Page>
  );
}
