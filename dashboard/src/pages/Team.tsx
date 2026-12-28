import { useState } from "react";
import { api, useApi } from "../api.ts";
import type { PageProps } from "../main.tsx";
import { Confirm, Field, Form, Loading, Page, Tag } from "../ui.tsx";

export interface Person { email: string; role: "manager" | "agent" }

/** Lists people and adds or removes them. The Team page and the Clients page share it. */
export function People({ path, people, mayAddManagers, reload }: { path: string; people: Person[]; mayAddManagers: boolean; reload: () => Promise<void> }) {
  const [added, setAdded] = useState<{ email: string; password: string | null } | null>(null);
  return (
    <div className="stack">
      {people.length === 0 && <p className="muted">Nobody has been added yet.</p>}
      {people.map((p) => (
        <div className="row" key={p.email}>
          <span>{p.email}</span><Tag>{p.role === "manager" ? "Manager" : "Agent"}</Tag>
          {(mayAddManagers || p.role === "agent") && <Confirm question="Remove access?" run={async () => { await api("PUT", path, { email: p.email, role: null }); await reload(); }}>Remove</Confirm>}
        </div>
      ))}
      {added && (
        <p className="notice" role="status">
          {added.password ? <>Give {added.email} this first password in private: <code>{added.password}</code> It is not shown again. They can change it after signing in.</>
            : <>{added.email} already has a sign-in and can use the same password.</>}
        </p>
      )}
      <Form label="Add person" submit={async ({ email, role }) => {
        const { password } = await api<{ password: string | null }>("PUT", path, { email, role: role ?? "agent" });
        setAdded({ email, password });
        await reload();
      }}>
        <div className="two">
          <Field label="Email"><input name="email" type="email" required /></Field>
          {mayAddManagers && <Field label="Access"><select name="role"><option value="manager">Manager: settings, knowledge, team and inbox</option><option value="agent">Agent: inbox and leads</option></select></Field>}
        </div>
      </Form>
    </div>
  );
}

export function Team({ business, admin }: PageProps) {
  const path = `/businesses/${business}/team`;
  const { data, error, reload } = useApi<Person[]>(path);
  return (
    <Page title="Team" intro="These people can sign in and see this client's agents. They cannot see any other client.">
      {!data ? <Loading error={error} /> : <div className="sheet pad"><People path={path} people={data} mayAddManagers={admin} reload={reload} /></div>}
    </Page>
  );
}
