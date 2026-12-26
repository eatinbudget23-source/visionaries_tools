import { useState } from "react";
import { api, useApi } from "../api.ts";
import { API } from "../config.ts";
import { nearDatabase } from "../region.ts";
import type { PageProps } from "../main.tsx";
import { Action, Field, Form, Loading, Page, Tag } from "../ui.tsx";

interface Channel { id: string; provider: "meta" | "dialog360"; phone_number_id: string; display_number: string; is_test: boolean; waba_id: string; status: string; secrets_set: string[]; secrets_needed: string[] }
const PROVIDERS = { meta: "Meta WhatsApp Cloud API", dialog360: "360dialog" };
const SECRETS: Record<string, [string, string]> = {
  access_token: ["Access token", "From WhatsApp, API setup in your Meta app"],
  app_secret: ["App secret", "From App settings, Basic in your Meta app"],
  verify_token: ["Verify token", "Make up a long random phrase, and enter the same one in Meta"],
  api_key: ["API key", "From your 360dialog account"],
  webhook_token: ["Webhook token", "Make up a long random phrase. 360dialog must send it as an Authorization header: Bearer, a space, then the phrase"],
};

function Check({ path }: { path: string }) {
  const [result, setResult] = useState<{ ok: boolean; detail: string } | null>(null);
  return <>
    <Action run={async () => setResult(await api("POST", path))}>Check connection</Action>
    {result && <span className={result.ok ? "saved" : "action-error"} role="status">{result.detail}</span>}
  </>;
}

export function Integrations({ business, admin }: PageProps) {
  const path = `/businesses/${business}/channels`;
  const { data, error, reload } = useApi<Channel[]>(path);
  const [adding, setAdding] = useState(false);
  return (
    <Page title="WhatsApp" intro="Start with Meta's test number. Your existing WhatsApp Business number is not touched."
      action={admin && !adding && <button className="primary" onClick={() => setAdding(true)}>Connect a number</button>}>
      {adding && (
        <div className="sheet pad">
          <Form label="Connect number" onCancel={() => setAdding(false)} submit={async (v) => {
            await api("POST", path, { provider: v.provider, phone_number_id: v.phone_number_id.trim(), display_number: v.display_number, app_id: v.app_id.trim(), waba_id: v.waba_id.trim(), is_test: v.is_test === "on" });
            setAdding(false);
            await reload();
          }}>
            <div className="two">
              <Field label="Provider"><select name="provider">{Object.entries(PROVIDERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <Field label="Phone number ID" hint="A long number from Meta, not the phone number itself"><input name="phone_number_id" inputMode="numeric" required /></Field>
              <Field label="Phone number" hint="Shown here only"><input name="display_number" /></Field>
              <Field label="WhatsApp account ID" hint="Optional. Meta calls it the WhatsApp Business Account ID"><input name="waba_id" inputMode="numeric" /></Field>
              <Field label="Meta app ID" hint="Needed only if one app serves several numbers"><input name="app_id" inputMode="numeric" /></Field>
            </div>
            <label className="check"><input type="checkbox" name="is_test" defaultChecked /> This is a test number</label>
          </Form>
        </div>
      )}
      {!data ? <Loading error={error} /> : (
        <div className="sheet">
          {data.length === 0 && <p className="pad muted">No number is connected. Demo links and website chat work without one.</p>}
          {data.map((c) => (
            <article className="entry" key={c.id}>
              <div className="row"><h2>{c.display_number || c.phone_number_id}</h2><Tag>{PROVIDERS[c.provider]}</Tag>{c.is_test && <Tag>Test number</Tag>}
                {c.status === "active" ? <Tag tone="good">On</Tag> : <Tag>Off</Tag>}</div>
              {admin && <><Field label="Webhook address"><input readOnly value={nearDatabase(`${API}/webhook/${c.id}`)} onFocus={(e) => e.target.select()} /></Field>
              <div className="two">
                {c.secrets_needed.map((kind) => (
                  <Form key={kind} label={c.secrets_set.includes(kind) ? "Replace" : "Save"} submit={async ({ value }) => {
                    await api("PUT", `${path}/${c.id}/secret`, { kind, value });
                    await reload();
                  }}>
                    <Field label={SECRETS[kind][0]} hint={SECRETS[kind][1]}>
                      <input name="value" type="password" autoComplete="off" minLength={8} placeholder={c.secrets_set.includes(kind) ? "Saved. It cannot be shown again." : ""} required />
                    </Field>
                  </Form>
                ))}
              </div></>}
              <div className="row"><Check path={`${path}/${c.id}/check`} />{admin && <Action run={async () => { await api("PATCH", `${path}/${c.id}`, { status: c.status === "active" ? "inactive" : "active" }); await reload(); }}>{c.status === "active" ? "Turn off" : "Turn on"}</Action>}</div>
            </article>
          ))}
        </div>
      )}
    </Page>
  );
}
