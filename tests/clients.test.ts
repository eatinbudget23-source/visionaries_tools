import { afterAll, beforeAll, expect, test } from "vitest";
import { draft, studio } from "./setup.ts";

let s: Awaited<ReturnType<typeof studio>>;
let clients: Record<string, string>;
beforeAll(async () => {
  s = await studio("t_clients");
  clients = Object.fromEntries((await s.sql`select name, id from studio.clients`).map((c) => [c.name, c.id]));
  await s.sql`insert into studio.staff (email, role) values ('owner@eib.example', 'member'), ('desk@eib.example', 'member')`;
  await s.sql`insert into studio.members (email, client_id, role) values
    ('owner@eib.example', ${clients["Eat in Budget"]}, 'manager'), ('desk@eib.example', ${clients["Eat in Budget"]}, 'agent')`;
});
afterAll(() => s.stop());

test("a client sees only its own agents and no platform data", async () => {
  const { data } = await s.as("owner@eib.example")("GET", "/overview");
  expect(data.businesses.map((b: any) => [b.name, b.level])).toEqual([["Eat in Budget", "manager"]]);
  expect(data.platform).toBeNull();
  for (const path of ["/system", "/clients", "/setup"]) expect((await s.as("owner@eib.example")("GET", path)).status).toBe(403);
});

test("a client cannot reach any route of another client", async () => {
  const owner = s.as("owner@eib.example");
  const other = `/businesses/${s.visionaries}`;
  const id = crypto.randomUUID();
  const routes: [string, string, object?][] = [
    ["GET", ""], ["PATCH", "", { name: "x" }], ["GET", "/team"], ["PUT", "/team", { email: "a@b.example", role: "agent" }],
    ["GET", "/knowledge"], ["POST", "/knowledge", { topic: "general", title: "x", content: "y" }], ["PATCH", `/knowledge/${id}`, { title: "x" }],
    ["POST", `/knowledge/${id}/approve`, { title: "x", content: "y" }], ["GET", "/conversations"], ["GET", `/conversations/${id}`],
    ["POST", `/conversations/${id}/reply`, { text: "x" }], ["POST", `/conversations/${id}/take-over`], ["POST", `/conversations/${id}/resume`],
    ["POST", `/conversations/${id}/close`], ["DELETE", `/conversations/${id}`], ["GET", "/leads"], ["PATCH", `/leads/${id}`, { status: "closed" }],
    ["GET", "/channels"], ["POST", "/channels", {}], ["PATCH", `/channels/${id}`, {}], ["PUT", `/channels/${id}/secret`, {}], ["POST", `/channels/${id}/check`],
    ["POST", "/signup", {}], ["GET", "/setup"], ["GET", "/tickets"], ["POST", `/tickets/${id}/resolve`, {}], ["POST", `/tickets/${id}/reopen`], ["GET", "/links"], ["POST", "/links", { kind: "demo" }], ["PATCH", `/links/${id}`, { active: false }], ["GET", "/usage"],
  ];
  for (const [method, path, body] of routes) {
    expect([method, path, (await owner(method, other + path, body)).status]).toEqual([method, path, 404]);
  }
});

test("a manager runs the agent but cannot raise limits, approve facts or connect WhatsApp", async () => {
  const owner = s.as("owner@eib.example");
  const eib = `/businesses/${s.eib}`;
  expect((await owner("PATCH", eib, { greeting: "Hello!" })).status).toBe(200);
  for (const change of [{ monthly_limit_usd: 900 }, { ai_model: "gpt-6.1-terra" }, { status: "inactive" }]) expect((await owner("PATCH", eib, change)).status).toBe(403);
  const [entry] = await s.sql`select id, title, content from studio.knowledge_entries limit 1`;
  expect((await owner("POST", `${eib}/knowledge/${entry.id}/approve`, { title: entry.title, content: entry.content })).status).toBe(403);
  expect((await owner("POST", `${eib}/channels`, { provider: "meta", phone_number_id: "1234567" })).status).toBe(403);
  expect((await s.as("desk@eib.example")("PATCH", eib, { greeting: "x" })).status).toBe(403);
  expect((await s.as("desk@eib.example")("GET", `${eib}/conversations`)).status).toBe(200);
});

test("people are added with a first password and lose access when removed", async () => {
  const owner = s.as("owner@eib.example");
  const team = `/businesses/${s.eib}/team`;
  expect((await owner("PUT", team, { email: "New@EIB.example", role: "agent" })).data).toEqual({ password: "first-password" });
  expect((await s.as("new@eib.example")("GET", `/businesses/${s.eib}/leads`)).status).toBe(200);
  expect((await owner("PUT", team, { email: "boss@eib.example", role: "manager" })).status).toBe(403);
  expect((await owner("PUT", team, { email: "admin@test.example", role: "agent" })).status).toBe(409);
  expect((await owner("PUT", team, { email: "new@eib.example", role: null })).status).toBe(200);
  expect((await s.as("new@eib.example")("GET", `/businesses/${s.eib}/leads`)).status).toBe(404);
  expect((await s.admin("PUT", `/clients/${clients.Visionaries}/people`, { email: "existing@v.example", role: "manager" })).data).toEqual({ password: null });
});

test("a client can own several agents, up to its plan", async () => {
  await s.admin("PUT", "/plans", { id: "small", name: "Small", max_agents: 1, monthly_replies: 1 });
  const { data: client } = await s.admin("POST", "/clients", { name: "Bakery", plan_id: "small" });
  const agent = (slug: string) => s.admin("POST", "/businesses", { name: slug, slug, client_id: client.id, ai_provider: "openai", ai_model: "gpt-6-luna" });
  const first = await agent("bakery-one");
  expect(first.status).toBe(200);
  expect((await agent("bakery-two")).status).toBe(409);
  await s.admin("PUT", "/plans", { id: "small", name: "Small", max_agents: 2, monthly_replies: 1 });
  expect((await agent("bakery-two")).status).toBe(200);

  // The plan's replies are shared by all agents of the client.
  s.state.drafts = [draft()];
  const chat = await s.chat(first.data.id);
  expect((await chat.say("hi")).data.with_team).toBe(false);
  expect((await chat.say("hi again")).data.with_team).toBe(true);
  const [handover] = await s.sql`select reason from studio.handovers where business_id = ${first.data.id}`;
  expect(handover.reason).toBe("plan_limit");

  await s.admin("PATCH", `/clients/${client.id}`, { status: "inactive" });
  expect((await chat.read()).status).toBe(401);
  expect((await s.admin("PATCH", `/businesses/${first.data.id}`, { status: "active" })).status).toBe(409);
});

test("deleting a chat erases the customer, and old chats are purged", async () => {
  const chat = await s.chat(s.eib);
  await chat.say("my number is 0300 1234567");
  const newest = async () => (await s.sql`select id, contact_id from studio.conversations where business_id = ${s.eib} order by created_at desc limit 1`)[0];
  const one = await newest();
  expect((await s.as("desk@eib.example")("DELETE", `/businesses/${s.eib}/conversations/${one.id}`)).status).toBe(403);
  expect((await s.as("owner@eib.example")("DELETE", `/businesses/${s.eib}/conversations/${one.id}`)).status).toBe(200);
  expect(await s.sql`select 1 from studio.messages where conversation_id = ${one.id}`).toHaveLength(0);
  expect(await s.sql`select 1 from studio.contacts where id = ${one.contact_id}`).toHaveLength(0);

  await (await s.chat(s.eib)).say("old");
  const old = await newest();
  await (await s.chat(s.eib)).say("recent");
  const recent = await newest();
  await s.sql`update studio.conversations set last_message_at = now() - interval '366 days' where id = ${old.id}`;
  await s.sql`select studio.purge_old_data()`;
  const left = (await s.sql`select id from studio.conversations where id in (${old.id}, ${recent.id})`).map((r) => r.id);
  expect(left).toEqual([recent.id]);
});

test("a real WhatsApp number stays off until production is enabled", async () => {
  const eib = `/businesses/${s.eib}/channels`;
  const { data } = await s.admin("POST", eib, { provider: "meta", phone_number_id: "5551234", is_test: false });
  for (const kind of ["access_token", "app_secret", "verify_token"]) await s.admin("PUT", `${eib}/${data.id}/secret`, { kind, value: "12345678" });
  expect((await s.admin("PATCH", `${eib}/${data.id}`, { status: "active" })).status).toBe(409);
  s.state.sendReplies = [Response.json({ display_phone_number: "+1 555", verified_name: "Test" }), Response.json({}), Response.json({ error: { message: "Invalid token" } }, { status: 401 })];
  expect((await s.admin("POST", `${eib}/${data.id}/check`)).data).toEqual({ ok: true, detail: "Connected to +1 555, Test." });
  expect((await s.admin("POST", `${eib}/${data.id}/check`)).data.ok).toBe(false);
});

test("a website can check its connection key, only from its own address", async () => {
  const { data: link } = await s.admin("POST", `/businesses/${s.eib}/links`, { kind: "widget", allowed_origins: ["https://shop.example"] });
  const check = (origin: string, token = link.token) => s.call("GET", `/chat/status?token=${token}`, undefined, { origin });
  expect((await check("https://shop.example")).data).toEqual({ connected: true, name: "Eat in Budget" });
  expect((await check("https://other.example")).status).toBe(403);
  expect((await check("https://shop.example", "x".repeat(32))).status).toBe(404);
});

test("one form sets up a client that is ready to test", async () => {
  const form = { client_name: "Bella Salon", name: "Bella", template: "reception", description: "A salon in Lahore", website: "https://bella.example", facts: { hours: "Open 10 to 8.", pricing: "" }, manager_email: "owner@bella.example" };
  expect((await s.as("owner@eib.example")("POST", "/setup", form)).status).toBe(403);
  const { status, data } = await s.admin("POST", "/setup", form);
  expect(status).toBe(200);
  expect(data).toMatchObject({ password: "first-password", problem: "", demo_token: expect.any(String) });
  const owner = s.as("owner@bella.example");
  expect((await owner("GET", "/overview")).data.businesses.map((b: any) => b.name)).toEqual(["Bella"]);
  expect((await owner("GET", `/businesses/${data.business}`)).data).toMatchObject({ links: [{ label: "Website", url: "https://bella.example" }], intents: expect.arrayContaining([expect.objectContaining({ key: "appointment" })]) });
  expect((await owner("GET", `/businesses/${data.business}/knowledge`)).data).toMatchObject([{ title: "Opening hours", content: "Open 10 to 8.", status: "pending" }]); // Nothing is approved for them.
  expect((await owner("GET", `/businesses/${data.business}/setup`)).data).toMatchObject({ approved: 0, pending: 1, tested: false, demo_token: data.demo_token, website: false, whatsapp: null, people: 1, described: true });
  expect((await s.admin("POST", "/setup", form)).status).toBe(409); // The name is taken, and nothing was half created.
  expect((await s.admin("POST", "/setup", { ...form, client_name: "" })).status).toBe(400);
  expect((await s.sql`select 1 from studio.businesses where name = 'Bella'`)).toHaveLength(1);
});
