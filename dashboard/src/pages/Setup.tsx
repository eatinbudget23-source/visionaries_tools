import { type ReactNode, useState } from "react";
import { api, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Field, Form, Loading, Page, Tag } from "../ui.tsx";
import type { ClientList } from "./Clients.tsx";

interface Progress {
  status: string; described: boolean; approved: number; pending: number; tested: boolean; demo_token: string | null; website: boolean; people: number;
  whatsapp: "ok" | "warning" | "error" | "unknown" | null; whatsapp_started: boolean; ai_key: boolean; alert_emails: number; resume_after_minutes: number | null;
}
const demoLink = (token: string) => new URL(`demo.html#${token}`, location.href.split("#")[0]).href;

/** What is left before the agent can serve customers. Each step says what to do and links to the place. */
export function Setup({ business, manager }: PageProps) {
  const { data: p, error } = useApi<Progress>(`/businesses/${business}/setup`, 15_000);
  if (!p) return <Page title="Setup guide"><Loading error={error} /></Page>;
  const link = (page: string, label: string) => <a href={`#/${business}/${page}`}>{label}</a>;
  const needed: [boolean, string, ReactNode][] = [
    [p.described, "Describe the business", <>One or two sentences tell the AI who it works for. {link("agent", "Open agent settings")}</>],
    [p.approved > 0, "Approve the facts it may state", <>{p.approved} approved{p.pending > 0 && `, ${p.pending} to check`}. The AI never states a price or policy that is not approved. {link("knowledge", "Open knowledge")}</>],
    [p.tested, "Try it yourself", p.demo_token ? <>Write to it as a customer would, in every language you need. <a href={demoLink(p.demo_token)} target="_blank" rel="noreferrer">Open the test chat</a></> : <>Create a demo link first. {link("share", "Open demo and website chat")}</>],
    [p.website || p.whatsapp === "ok" || p.whatsapp === "warning", "Go live on a channel", <>
      Website chat: {p.website ? "ready" : "not set up"}. {link("share", "Set up website chat")}<br />
      WhatsApp: {p.whatsapp === "error" ? "needs attention" : p.whatsapp ? "connected" : p.whatsapp_started ? "started, not switched on" : "not set up"}. {manager && link("integrations", "Set up WhatsApp")}</>],
  ];
  const extra: [boolean, string, ReactNode][] = [
    [p.people > 0, "Add the people who answer tickets", <>{p.people} {p.people === 1 ? "person has" : "people have"} access. {manager && link("team", "Open team")}</>],
    [p.resume_after_minutes !== null, "Decide when the AI takes a chat back", <>{p.resume_after_minutes === null ? "Staff hand each chat back themselves." : "The AI takes over again when staff go quiet."} {link("agent", "Change")}</>],
  ];
  const left = needed.filter(([done]) => !done).length;
  const steps = (rows: typeof needed) => rows.map(([done, title, text]) => (
    <li className="entry" key={title}><div className="row"><h2>{title}</h2>{done ? <Tag tone="good">Done</Tag> : <Tag tone="wait">To do</Tag>}</div><p>{text}</p></li>
  ));
  return (
    <Page title="Setup guide" intro={left ? `${left} of ${needed.length} steps left before customers can use it.` : "Ready for customers."}>
      {p.status !== "active" && <p className="notice">This agent is inactive, so its chats do not work. {link("agent", "Activate it")}</p>}
      {!p.ai_key && <p className="notice bad">No AI key is saved for this agent's provider, so every chat goes to a person.</p>}
      <ol className="sheet steps">{steps(needed)}</ol>
      <h2>Worth doing too</h2>
      <ul className="sheet steps">{steps(extra)}</ul>
    </Page>
  );
}

interface Options { templates: { key: string; label: string }[]; facts: { key: string; title: string }[] }
interface Created { business: string; demo_token: string; password: string | null; problem: string; email: string; name: string }

/** One form instead of five pages: client, agent, first facts, test chat and the manager's sign-in. */
export function SetUpClient({ refresh }: { refresh: () => Promise<void> }) {
  const options = useApi<Options>("/setup");
  const clients = useApi<ClientList>("/clients");
  const [client, setClient] = useState("");
  const [made, setMade] = useState<Created | null>(null);
  if (!options.data || !clients.data) return <Page title="Set up a client"><Loading error={options.error || clients.error} /></Page>;
  if (made) return (
    <Page title={`${made.name} is set up`} intro="Next, approve its facts and try the test chat.">
      <div className="sheet pad stack">
        {made.password && <p className="notice">First password for {made.email}: <code>{made.password}</code><br />Copy it now. It is shown only once, and they can change it after signing in.</p>}
        {!made.password && made.email && !made.problem && <p>{made.email} already has a sign-in and can now see this client.</p>}
        {made.problem && <p className="notice bad" role="alert">{made.problem}</p>}
        <Field label="Test chat"><input readOnly value={demoLink(made.demo_token)} onFocus={(e) => e.target.select()} /></Field>
        <div className="row"><a className="primary" href={`#/${made.business}/setup`}>Open the setup guide</a><a href={`#/${made.business}/knowledge`}>Approve the facts</a></div>
      </div>
    </Page>
  );
  return (
    <Page title="Set up a client" intro="One form creates the client, its AI employee and a private test chat. Leave out what you do not know yet.">
      <div className="sheet pad">
        <Form label="Set up client" submit={async (v) => {
          const facts = Object.fromEntries(options.data!.facts.map((f) => [f.key, v[`fact_${f.key}`]]).filter(([, text]) => text.trim()));
          const result = await api("POST", "/setup", {
            client_id: client || null, client_name: client ? "" : v.client_name, ...(client ? {} : { plan_id: v.plan_id }), name: v.name, template: v.template,
            description: v.description, website: v.website, greeting: v.greeting, facts, manager_email: v.manager_email,
          });
          await refresh();
          setMade({ ...result, email: v.manager_email, name: v.name });
        }}>
          <h2>The client</h2>
          <div className="two">
            <Field label="Client"><select value={client} onChange={(e) => setClient(e.target.value)}><option value="">New client</option>{clients.data.clients.filter((c) => c.status === "active").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            {!client && <Field label="Client name"><input name="client_name" maxLength={120} required /></Field>}
            {!client && <Field label="Plan"><select name="plan_id">{clients.data.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
            <Field label="Manager's email" hint="Optional. They get their own sign-in and see only this client."><input name="manager_email" type="email" /></Field>
          </div>
          <h2>The AI employee</h2>
          <div className="two">
            <Field label="Job"><select name="template">{options.data.templates.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></Field>
            <Field label="Name" hint="Customers see this name."><input name="name" maxLength={120} required /></Field>
            <Field label="Website"><input name="website" type="url" pattern="https://.*" placeholder="https://" /></Field>
            <Field label="Greeting"><input name="greeting" placeholder="Hello! How can I help you today?" maxLength={500} dir="auto" /></Field>
          </div>
          <Field label="What the business does"><textarea name="description" maxLength={2000} dir="auto" /></Field>
          <h2>First facts</h2>
          <p className="muted">Write them as a customer should hear them. You approve each one before the AI may use it.</p>
          <div className="two">
            {options.data.facts.map((f) => <Field key={f.key} label={f.title}><textarea name={`fact_${f.key}`} maxLength={4000} dir="auto" /></Field>)}
          </div>
        </Form>
      </div>
    </Page>
  );
}
