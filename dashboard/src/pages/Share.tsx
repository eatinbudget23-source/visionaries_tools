import { useState } from "react";
import { api, useApi } from "../api.ts";
import { API } from "../config.ts";
import type { PageProps } from "../main.tsx";
import { Action, Field, Form, Loading, Page, Tag } from "../ui.tsx";

interface Link { id: string; kind: "demo" | "widget"; token: string; label: string; active: boolean; expires_at: string | null; daily_message_limit: number; session_message_limit: number; allowed_origins: string[]; messages_24h: number }

const base = new URL(".", location.href.split("#")[0]).href;
const address = (link: Link) => link.kind === "demo" ? `${base}demo.html#${link.token}`
  : `<script src="${base}widget.js" data-api="${API}" data-token="${link.token}" async></script>`;

function Copy({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy">
      <input readOnly aria-label={label} value={value} onFocus={(e) => e.target.select()} />
      <button onClick={async () => { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}

export function Share({ business, manager }: PageProps) {
  const path = `/businesses/${business}/links`;
  const { data, error, reload } = useApi<Link[]>(path);
  const [adding, setAdding] = useState<Link["kind"] | null>(null);
  return (
    <Page title="Demo and website chat" intro="These work without WhatsApp. Anyone with a demo link can chat with the agent until its daily limit is reached."
      action={manager && !adding && <div className="row"><button className="primary" onClick={() => setAdding("demo")}>Create demo link</button><button onClick={() => setAdding("widget")}>Add to a website</button></div>}>
      {adding && (
        <div className="sheet pad">
          <Form label={adding === "demo" ? "Create demo link" : "Create website chat"} onCancel={() => setAdding(null)} submit={async (v) => {
            await api("POST", path, {
              kind: adding, label: v.label, daily_message_limit: Number(v.daily), session_message_limit: Number(v.session),
              ...(v.expires ? { expires_at: new Date(`${v.expires}T23:59:59`).toISOString() } : {}),
              ...(v.site ? { allowed_origins: v.site.split(/[\s,]+/).filter(Boolean).map((s) => s.replace(/\/$/, "")) } : {}),
            });
            setAdding(null);
            await reload();
          }}>
            <Field label="Name"><input name="label" maxLength={120} placeholder={adding === "demo" ? "Client meeting" : "Main website"} required /></Field>
            {adding === "widget" && <Field label="Website addresses" hint="The chat only runs on these. Include the www version if you use it."><input name="site" placeholder="https://example.com https://www.example.com" required /></Field>}
            <div className="two">
              <Field label="Messages per day"><input name="daily" type="number" min="1" max="5000" defaultValue={100} required /></Field>
              <Field label="Messages per visitor"><input name="session" type="number" min="1" max="200" defaultValue={30} required /></Field>
              <Field label="Stops working after" hint="Optional"><input name="expires" type="date" /></Field>
            </div>
          </Form>
        </div>
      )}
      {!data ? <Loading error={error} /> : (
        <div className="sheet">
          {data.length === 0 && <p className="pad muted">No links yet. Create a demo link to try this agent in the browser.</p>}
          {data.map((link) => {
            const expired = !!link.expires_at && new Date(link.expires_at) < new Date();
            return (
              <article className="entry" key={link.id}>
                <div className="row"><h2>{link.label || "Unnamed"}</h2><Tag>{link.kind === "demo" ? "Demo link" : "Website chat"}</Tag>
                  {expired ? <Tag tone="bad">Expired</Tag> : link.active ? <Tag tone="good">On</Tag> : <Tag>Off</Tag>}</div>
                {link.kind === "demo" ? <Copy value={address(link)} label="Demo link" /> : (
                  <div className="two">
                    <Field label="WordPress" hint="Paste this connection key into the Visionaries AI Assistant plugin."><Copy value={link.token} label="Connection key" /></Field>
                    <Field label="Any other website" hint="Paste this before the closing body tag."><Copy value={address(link)} label="Code for the website" /></Field>
                  </div>
                )}
                <small>{link.messages_24h} messages in 24 hours, limit {link.daily_message_limit}. {link.session_message_limit} per visitor.
                  {link.expires_at && ` Stops ${new Date(link.expires_at).toLocaleDateString("en-GB")}.`}{link.allowed_origins.length > 0 && ` Runs on ${link.allowed_origins.join(", ")}.`}</small>
                <div className="row">
                  {link.kind === "demo" && link.active && !expired && <a href={address(link)} target="_blank" rel="noopener">Open the chat</a>}
                  {manager && <Action run={async () => { await api("PATCH", `${path}/${link.id}`, { active: !link.active }); await reload(); }}>{link.active ? "Turn off" : "Turn on"}</Action>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </Page>
  );
}
