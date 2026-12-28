import { afterAll, beforeAll, expect, test } from "vitest";
import { studio } from "./setup.ts";

let s: Awaited<ReturnType<typeof studio>>;
beforeAll(async () => { s = await studio("t_tenancy"); });
afterAll(() => s.stop());

test("a tenant query sees and changes only its own business, even without a filter", async () => {
  await s.deps.db.tenant(s.visionaries, async (tx) => {
    expect((await tx`select slug from studio.businesses`).map((r) => r.slug)).toEqual(["visionaries"]);
    expect(await tx`select 1 from studio.knowledge_entries`).toHaveLength(0);
    expect(await tx`update studio.businesses set tone = 'x' where slug = 'eat-in-budget' returning id`).toHaveLength(0);
  });
});

test("a tenant query cannot write into another business", async () => {
  const write = s.deps.db.tenant(s.visionaries, (tx) => tx`insert into studio.knowledge_entries (business_id, title, content) values (${s.eib}, 'x', 'y')`);
  await expect(write).rejects.toThrow(/row-level security/);
});

test("without a business set, nothing is visible", async () => {
  const rows = await s.deps.db.system(async (tx) => {
    await tx`set local role studio_app`;
    return tx`select 1 from studio.businesses`;
  });
  expect(rows).toHaveLength(0);
});

test("every studio table has row level security", async () => {
  const off = await s.sql`select relname from pg_class where relnamespace = 'studio'::regnamespace and relkind = 'r' and not relrowsecurity`;
  expect(off).toHaveLength(0);
});

test("the public Supabase roles have no way into the schema", async () => {
  // Supabase's anon and authenticated roles inherit only what PUBLIC has.
  const [row] = await s.sql`select
    has_schema_privilege('public', 'studio', 'usage') as schema,
    (select count(*)::int from pg_proc where pronamespace = 'studio'::regnamespace and has_function_privilege('public', oid, 'execute')) as functions`;
  expect(row).toEqual({ schema: false, functions: 0 });
});

test("foreign keys refuse a link across businesses", async () => {
  const [contact] = await s.sql`insert into studio.contacts (business_id, kind, external_id) values (${s.eib}, 'web', 'a') returning id`;
  const [link] = await s.sql`insert into studio.web_links (business_id, kind, token) values (${s.visionaries}, 'demo', ${"t".repeat(24)}) returning id`;
  const mix = s.sql`insert into studio.conversations (business_id, contact_id, web_link_id, session_hash) values (${s.visionaries}, ${contact.id}, ${link.id}, 'h')`;
  await expect(mix).rejects.toThrow(/foreign key/);
});

test("the admin API cannot reach a record through the wrong business", async () => {
  const [entry] = await s.sql`select id from studio.knowledge_entries where business_id = ${s.eib} limit 1`;
  expect((await s.admin("PATCH", `/businesses/${s.visionaries}/knowledge/${entry.id}`, { content: "hacked" })).status).toBe(404);
  const channel = await s.connect(s.eib, "11111111");
  expect((await s.admin("PUT", `/businesses/${s.visionaries}/channels/${channel}/secret`, { kind: "app_secret", value: "12345678" })).status).toBe(404);
  const secret = await s.deps.db.tenant(s.visionaries, (tx) => tx`select studio.get_channel_secret(${channel}, 'app_secret') as v`);
  expect(secret[0].v).toBeNull();
});

test("secrets are never returned", async () => {
  const { data } = await s.admin("GET", `/businesses/${s.eib}/channels`);
  expect(data.channels[0].secrets_set).toEqual(["access_token", "app_secret", "verify_token"]);
  expect(JSON.stringify(data)).not.toContain("meta-app-secret");
  const [log] = await s.sql`select string_agg(subject, ' ') as all from studio.audit_log`;
  expect(log.all).not.toContain("meta-app-secret");
});

test("staff rules", async () => {
  expect((await s.call("GET", "/admin/overview")).status).toBe(401);
  expect((await s.as("stranger@test.example")("GET", "/overview")).status).toBe(403);
  expect((await s.agent("GET", "/overview")).status).toBe(200);
  expect((await s.agent("PATCH", `/businesses/${s.eib}`, { ai_paused: true })).status).toBe(403);
  expect((await s.agent("GET", `/businesses/${s.eib}/channels`)).status).toBe(403);
  await s.sql`update studio.staff set active = false where email = 'agent@test.example'`;
  expect((await s.agent("GET", "/overview")).status).toBe(403);
});

test("agents can be created, edited and deactivated", async () => {
  const [{ id: client_id }] = await s.sql`select id from studio.clients limit 1`;
  const model = { ai_provider: "openai", ai_model: "gpt-6-luna", client_id };
  const made = await s.admin("POST", "/businesses", { name: "Test Shop", slug: "test-shop", ...model, intents: [{ key: "help", description: "Help" }] });
  expect(made.status).toBe(200);
  expect((await s.admin("POST", "/businesses", { name: "Again", slug: "test-shop", ...model })).status).toBe(409);
  expect((await s.admin("POST", "/businesses", { name: "Bad", slug: "bad-model", ai_provider: "openai", ai_model: "nope" })).status).toBe(400);
  expect((await s.admin("PATCH", `/businesses/${made.data.id}`, { status: "inactive", monthly_limit_usd: 2.5 })).status).toBe(200);
  const { data } = await s.admin("GET", `/businesses/${made.data.id}`);
  expect(data).toMatchObject({ status: "inactive", monthly_limit_usd: 2.5, intents: [{ key: "help" }] });
});

test("knowledge starts unapproved, and an edit removes approval", async () => {
  expect(await s.sql`select 1 from studio.knowledge_entries where status = 'approved'`).toHaveLength(0);
  expect((await s.approve(s.eib, "Minimum order")).data).toMatchObject({ status: "approved", approved_by: "admin@test.example" });
  const [entry] = await s.sql`select * from studio.knowledge_entries where title = 'Minimum order'`;
  const path = `/businesses/${s.eib}/knowledge/${entry.id}`;
  expect((await s.admin("PATCH", path, { status: "approved" })).status).toBe(400);
  expect((await s.admin("PATCH", path, { content: "The minimum order is Rs 300." })).data).toMatchObject({ status: "pending", approved_by: null });
  expect((await s.admin("POST", `${path}/approve`, { title: entry.title, content: entry.content })).status).toBe(409);
});
