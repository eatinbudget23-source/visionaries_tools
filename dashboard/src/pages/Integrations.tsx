import { useState } from "react";
import { api, useApi } from "../api.ts";
import { API } from "../config.ts";
import { nearDatabase } from "../region.ts";
import type { PageProps } from "../main.tsx";
import { openSignup, type SignupConfig } from "../signup.ts";
import { Action, Field, Form, Loading, Page, Tag, when } from "../ui.tsx";

interface Channel { id: string; provider: "meta" | "dialog360"; phone_number_id: string; display_number: string; is_test: boolean; waba_id: string; status: string; secrets_set: string[]; secrets_needed: string[]; onboarding: string; health: "ok" | "warning" | "error" | "unknown"; health_detail: string; checked_at: string | null; token_expires_at: string | null; token_lasts: boolean;
  last_received_at: string | null; last_delivered_at: string | null; undelivered_24h: number }
interface Data { channels: Channel[]; signup: SignupConfig | null }
const PROVIDERS = { meta: "Meta WhatsApp Cloud API", dialog360: "360dialog" };
const SECRETS: Record<string, [string, string]> = {
  access_token: ["Access token", "From WhatsApp, API setup in your Meta app"],
  app_secret: ["App secret", "From App settings, Basic in your Meta app"],
  verify_token: ["Verify token", "Make up a long random phrase, and enter the same one in Meta"],
  api_key: ["API key", "From your 360dialog account"],
  webhook_token: ["Webhook token", "Make up a long random phrase. 360dialog must send it as an Authorization header: Bearer, a space, then the phrase"],
};

/** How long until a moment, in the largest unit that still says something. */
const until = (iso: string) => {
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  if (minutes <= 0) return "";
  return minutes < 120 ? `${minutes} minutes` : minutes < 2880 ? `${Math.floor(minutes / 60)} hours` : `${Math.floor(minutes / 1440)} days`;
};

const HEALTH = { ok: ["Connected", "good"], warning: ["Token ends soon", "wait"], error: ["Needs attention", "bad"], unknown: ["Not checked yet", ""] } as const;

function Health({ c }: { c: Channel }) {
  const left = c.token_expires_at && until(c.token_expires_at);
  const token = c.token_lasts ? "Does not expire" : !c.token_expires_at ? "Meta has not said yet" : left ? `Ends in ${left}, ${when(c.token_expires_at)}` : `Ended ${when(c.token_expires_at)}`;
  return (
    <>
      <dl className="facts">
        <div><dt>Access token</dt><dd>{token}</dd></div>
        <div><dt>Last message received</dt><dd>{c.last_received_at ? when(c.last_received_at) : "None yet"}</dd></div>
        <div><dt>Last reply delivered</dt><dd>{c.last_delivered_at ? when(c.last_delivered_at) : "None yet"}</dd></div>
        <div><dt>Not delivered, 24 hours</dt><dd>{c.undelivered_24h}</dd></div>
        <div><dt>Last check</dt><dd>{c.checked_at ? when(c.checked_at) : "Not yet"}</dd></div>
      </dl>
      {c.health === "error" && <p className="notice bad">{left === "" ? "The access token has ended, so customers get no replies. Save a new one below." : c.health_detail}</p>}
      {c.health === "warning" && <p className="notice">Replies stop when the access token ends. Save a new one below. A system user token from Meta Business Settings lasts.</p>}
    </>
  );
}

function Check({ path, done }: { path: string; done: () => Promise<void> }) {
  const [result, setResult] = useState<{ ok: boolean; detail: string } | null>(null);
  return <>
    <Action run={async () => { setResult(await api("POST", path)); await done(); }}>Check connection</Action>
    {result && <span className={result.ok ? "saved" : "action-error"} role="status">{result.detail}</span>}
  </>;
}

export function Integrations({ business, admin }: PageProps) {
  const path = `/businesses/${business}/channels`;
  const { data, error, reload } = useApi<Data>(path, 30_000);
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
      {data && admin && <Existing signup={data.signup} business={business} done={reload} />}
      {!data ? <Loading error={error} /> : (
        <div className="sheet">
          {data.channels.length === 0 && <p className="pad muted">No number is connected. Demo links and website chat work without one.</p>}
          {data.channels.map((c) => (
            <article className="entry" key={c.id}>
              <div className="row"><h2>{c.display_number || c.phone_number_id}</h2><Tag>{PROVIDERS[c.provider]}</Tag>{c.is_test && <Tag>Test number</Tag>}
                {c.status === "active" ? <Tag tone={HEALTH[c.health][1]}>{HEALTH[c.health][0]}</Tag> : <Tag>Off</Tag>}
                {c.onboarding === "coexistence" && <Tag>Also on the WhatsApp Business app</Tag>}</div>
              <Health c={c} />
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
              <div className="row"><Check path={`${path}/${c.id}/check`} done={reload} />{admin && <Action run={async () => { await api("PATCH", `${path}/${c.id}`, { status: c.status === "active" ? "inactive" : "active" }); await reload(); }}>{c.status === "active" ? "Turn off" : "Turn on"}</Action>}</div>
            </article>
          ))}
        </div>
      )}
    </Page>
  );
}

/** Meta's own way to use one number in the WhatsApp Business app and here at the same time. */
function Existing({ signup, business, done }: { signup: SignupConfig | null; business: string; done: () => Promise<void> }) {
  return (
    <details className="sheet pad">
      <summary><b>Connect a number that is already on the WhatsApp Business app</b></summary>
      <div className="stack">
        <p>Meta calls this Coexistence. The business keeps its app and its chats, and the AI answers on the same number. When the owner writes in the app, the AI goes silent in that chat.</p>
        <p>Before you start: WhatsApp Business app 2.24.17 or newer, and the phone at hand. Linked devices are signed out once, and broadcast lists become read-only. Group chats stay in the app only.</p>
        {signup
          ? <Action className="primary" run={async () => { const result = await openSignup(signup); if (result) { await api("POST", `/businesses/${business}/signup`, result); await done(); } }}>Continue with Meta</Action>
          : <p className="notice">Not available yet. Meta allows this only for approved Tech Providers. Your existing numbers stay as they are.</p>}
      </div>
    </details>
  );
}
