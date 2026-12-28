import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { metaSignup } from "../supabase/functions/studio/messaging/signup.ts";
import { draft, studio, text, whatsapp } from "./setup.ts";

let s: Awaited<ReturnType<typeof studio>>;
let eib: string;
const EIB = "10000001", VIS = "20000002";
beforeAll(async () => { s = await studio("t_whatsapp"); eib = await s.connect(s.eib, EIB); await s.connect(s.visionaries, VIS); });
afterAll(() => s.stop());
beforeEach(() => { Object.assign(s.state, { drafts: [draft()], aiCalls: [], sent: [], sendReplies: [] }); });
let n = 0;
const id = () => `wamid.in.${++n}`;
const person = () => `92300${1000000 + ++n}`;
const status = async (body: string) => (await s.sql`select status from studio.messages where body = ${body} order by seq desc limit 1`)[0]?.status;

test("webhook address check", async () => {
  const path = (token: string) => `/webhook/${eib}?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${token}`;
  expect(await s.call("GET", path("verify-me"))).toMatchObject({ status: 200, data: 42 });
  expect((await s.call("GET", path("wrong"))).status).toBe(403);
  expect((await s.call("GET", "/webhook/nope")).status).toBe(404);
});

test("a call that Meta did not sign is refused", async () => {
  const payload = whatsapp(EIB, text(id(), "fake"));
  expect((await s.incoming(eib, payload, "wrong-secret")).status).toBe(403);
  expect((await s.call("POST", `/webhook/${eib}`, payload)).status).toBe(403);
  expect(await status("fake")).toBeUndefined();
});

test("a message is answered once, even when Meta delivers it three times at the same moment", async () => {
  const payload = whatsapp(EIB, text(id(), "hi"));
  const codes = await Promise.all([1, 2, 3].map(() => s.incoming(eib, payload)));
  expect(codes.map((c) => c.status)).toEqual([200, 200, 200]);
  await s.settle();
  await s.incoming(eib, payload); await s.settle();
  expect(s.state.sent).toHaveLength(1);
  expect(s.state.sent[0]).toMatchObject({
    url: `https://graph.facebook.com/v26.0/${EIB}/messages`, headers: { authorization: `Bearer token-${EIB}` },
    body: { to: "923001234567", text: { body: "Hello! How can I help?" } },
  });
});

test("messages sent together get one reply", async () => {
  const from = person();
  await s.incoming(eib, whatsapp(EIB, text(id(), "hello", from)));
  await s.incoming(eib, whatsapp(EIB, text(id(), "minimum order?", from)));
  await s.settle();
  expect(s.state.sent).toHaveLength(1);
});

test("delivery updates move forward only", async () => {
  s.state.drafts = [draft({ reply: "status test" })];
  s.state.sendReplies = [Response.json({ messages: [{ id: "wamid.status" }] })];
  await s.incoming(eib, whatsapp(EIB, text(id(), "x", person()))); await s.settle();
  const update = (st: string) => s.incoming(eib, whatsapp(EIB, { statuses: [{ id: "wamid.status", status: st }] }));
  expect(await status("status test")).toBe("sent");
  await update("read"); await update("delivered");
  expect(await status("status test")).toBe("read");
});

test("a busy provider is retried with the same reply, without paying for AI again", async () => {
  s.state.drafts = [draft({ reply: "retry test" })];
  s.state.sendReplies = [Response.json({ error: { message: "slow down" } }, { status: 429 })];
  await s.incoming(eib, whatsapp(EIB, text(id(), "x", person()))); await s.settle();
  expect(await status("retry test")).toBe("sending");
  await s.sql`update studio.jobs set run_after = now() where status = 'queued'`;
  await s.call("POST", "/worker", undefined, { authorization: "Bearer worker-secret" });
  expect(await status("retry test")).toBe("sent");
  expect(s.state.aiCalls).toHaveLength(1);
});

test("when nobody knows if a reply arrived, it is not sent twice", async () => {
  s.state.drafts = [draft({ reply: "timeout test" })];
  s.state.sendReplies = [new TypeError("network")];
  await s.incoming(eib, whatsapp(EIB, text(id(), "x", person()))); await s.settle();
  await s.call("POST", "/worker", undefined, { authorization: "Bearer worker-secret" });
  expect(await status("timeout test")).toBe("unconfirmed");
  expect(s.state.sent.filter((c) => c.url.endsWith("/messages"))).toHaveLength(1);
  expect((await s.sql`select reason from studio.handovers order by created_at desc limit 1`)[0].reason).toBe("delivery_problem");
});

test("a worker that dies while sending leaves the reply to staff", async () => {
  const from = person();
  s.state.drafts = [draft({ reply: "crash test" })];
  await s.incoming(eib, whatsapp(EIB, text(id(), "x", from))); await s.settle();
  await s.sql`update studio.messages set status = 'sending' where body = 'crash test'`;
  await s.sql`update studio.jobs set status = 'running', locked_until = now() - interval '1 minute' where id = (select job_id from studio.messages where body = 'crash test')`;
  s.state.sent = [];
  await s.call("POST", "/worker", undefined, { authorization: "Bearer worker-secret" });
  expect(await status("crash test")).toBe("unconfirmed");
  expect(s.state.sent).toHaveLength(0);
});

test("a number reaches only its own business", async () => {
  await s.incoming(eib, whatsapp(VIS, text(id(), "misrouted", person()))); // Signed by the other channel's address.
  expect(await status("misrouted")).toBeUndefined();
  const shared = await s.connect(s.eib, "30000003", "555"); await s.connect(s.visionaries, "40000004", "555");
  await s.incoming(shared, whatsapp("40000004", text(id(), "same app", person()))); await s.settle();
  const [row] = await s.sql`select business_id from studio.messages where body = 'same app'`;
  expect(row.business_id).toBe(s.visionaries);
});

test("STOP ends every message until the customer writes START, whatever staff do", async () => {
  const from = person();
  const say = async (words: string) => { await s.incoming(eib, whatsapp(EIB, text(id(), words, from))); await s.settle(); };
  await say("hello");
  s.state.sent.length = 0;
  const [c] = await s.sql`select c.id from studio.conversations c join studio.contacts t on t.id = c.contact_id where t.external_id = ${from}`;
  const chat = `/businesses/${s.eib}/conversations/${c.id}`;
  const state = async () => (await s.sql`select ai_paused, opted_out from studio.conversations where id = ${c.id}`)[0];
  await say("Stop.");
  await say("hello again");
  expect((await s.agent("POST", `${chat}/resume`)).status).toBe(409);
  expect((await s.agent("POST", `${chat}/reply`, { text: "Hi" })).status).toBe(409);
  await s.agent("POST", `${chat}/take-over`);
  await s.agent("POST", `${chat}/close`);
  expect(await state()).toEqual({ ai_paused: true, opted_out: true });
  // The database refuses as well, so an older version of the app cannot lift it either.
  await s.sql`update studio.conversations set ai_paused = false, opted_out = false where id = ${c.id}`;
  expect(await state()).toEqual({ ai_paused: true, opted_out: true });
  await expect(s.sql`insert into studio.messages (business_id, conversation_id, direction, author, body) values (${s.eib}, ${c.id}, 'out', 'staff', 'Hi')`).rejects.toThrow("STOP");
  // Erasing the chat keeps the number and its STOP, and nothing else.
  expect((await s.admin("DELETE", chat)).status).toBe(200);
  await s.sql`update studio.conversations set last_message_at = now() - interval '10 years' where id = ${c.id}`;
  await s.sql`select studio.purge_old_data()`; // The daily clean-up keeps it too.
  expect(await state()).toEqual({ ai_paused: true, opted_out: true });
  expect((await s.sql`select body from studio.messages where conversation_id = ${c.id}`).map((m) => m.body)).toEqual(["Stop."]);
  await say("please start my order");
  expect(s.state.sent).toHaveLength(0);
  await say("START");
  expect(await state()).toEqual({ ai_paused: false, opted_out: false });
  expect(s.state.sent).toHaveLength(1);
});

test("staff can reply on WhatsApp, but only within 24 hours", async () => {
  await s.incoming(eib, whatsapp(EIB, text(id(), "need a person", person()))); await s.settle();
  const [c] = await s.sql`select conversation_id as id from studio.messages where body = 'need a person'`;
  const path = `/businesses/${s.eib}/conversations/${c.id}/reply`;
  expect((await s.agent("POST", path, { text: "Hi, this is Omar." })).status).toBe(200);
  expect(s.state.sent.at(-1)!.body.text.body).toBe("Hi, this is Omar.");
  await s.sql`update studio.conversations set last_customer_at = now() - interval '25 hours' where id = ${c.id}`;
  expect((await s.agent("POST", path, { text: "late" })).status).toBe(409);
});

test("pausing a whole business silences the AI", async () => {
  await s.admin("PATCH", `/businesses/${s.eib}`, { ai_paused: true });
  await s.incoming(eib, whatsapp(EIB, text(id(), "paused?", person()))); await s.settle();
  expect(s.state.sent).toHaveLength(0);
  expect(await status("paused?")).toBe("received");
  await s.admin("PATCH", `/businesses/${s.eib}`, { ai_paused: false });
});

test("replies cost nothing until the free allowance is used", async () => {
  const cost = async () => Number((await s.sql`select cost_usd from studio.usage_events where kind = 'message' order by id desc limit 1`)[0].cost_usd);
  await s.incoming(eib, whatsapp(EIB, text(id(), "a", person()))); await s.settle();
  expect(await cost()).toBe(0);
  await s.sql`update studio.messaging_rates set free_per_month = 0`;
  await s.incoming(eib, whatsapp(EIB, text(id(), "b", person()))); await s.settle();
  expect(await cost()).toBe(0.015);
});

test("360dialog uses its own address, key and webhook token", async () => {
  const { data } = await s.admin("POST", `/businesses/${s.eib}/channels`, { provider: "dialog360", phone_number_id: "50000005" });
  const path = `/businesses/${s.eib}/channels/${data.id}`;
  expect((await s.admin("PATCH", path, { status: "active" })).status).toBe(409);
  await s.admin("PUT", `${path}/secret`, { kind: "api_key", value: "key-360-abc" });
  await s.admin("PUT", `${path}/secret`, { kind: "webhook_token", value: "hook-360-abc" });
  await s.admin("PATCH", path, { status: "active" });
  const payload = whatsapp("50000005", text(id(), "via 360", person()));
  expect((await s.call("POST", `/webhook/${data.id}`, payload)).status).toBe(403);
  expect((await s.call("POST", `/webhook/${data.id}`, payload, { authorization: "Bearer hook-360-abc" })).status).toBe(200);
  await s.settle();
  expect(s.state.sent[0]).toMatchObject({ url: "https://waba-v2.360dialog.io/messages", headers: { "d360-api-key": "key-360-abc" } });
});

test("a customer with a username and no phone number gets an answer", async () => {
  const { from: _, ...message } = text(id(), "username test").messages[0];
  await s.incoming(eib, whatsapp(EIB, { messages: [{ ...message, from_user_id: "PK.123abc" }], contacts: [{ user_id: "PK.123abc", profile: { name: "Sana" } }] }));
  await s.settle();
  expect(s.state.sent[0].body).toMatchObject({ recipient: "PK.123abc" });
  expect(s.state.sent[0].body).not.toHaveProperty("to");
  expect((await s.sql`select name from studio.contacts where external_id = 'PK.123abc'`)[0].name).toBe("Sana");
});

test("a wrong app secret and an expired token are explained in the error list", async () => {
  await s.sql`delete from studio.error_log`;
  for (let i = 0; i < 3; i++) await s.incoming(eib, whatsapp(EIB, text(id(), "x", person())), "wrong-secret");
  s.state.sendReplies = [Response.json({ error: { code: 190, message: "Session has expired" } }, { status: 401 })];
  await s.incoming(eib, whatsapp(EIB, text(id(), "x", person()))); await s.settle();
  const errors = (await s.sql`select message from studio.error_log order by id`).map((e) => e.message);
  expect(errors).toEqual([expect.stringContaining("app secret"), expect.stringContaining("access token has expired")]);
});

test("switching a number on asks Meta to deliver its messages", async () => {
  const { data } = await s.admin("POST", `/businesses/${s.eib}/channels`, { provider: "meta", phone_number_id: "60000006", waba_id: "777" });
  const path = `/businesses/${s.eib}/channels/${data.id}`;
  for (const [kind, value] of [["access_token", "token-6-abc"], ["app_secret", "secret-6-abc"], ["verify_token", "verify-6-abc"]]) await s.admin("PUT", `${path}/secret`, { kind, value });
  const status = async () => (await s.sql`select status from studio.channels where id = ${data.id}`)[0].status;
  s.state.sendReplies = [Response.json({ error: { message: "No permission" } }, { status: 403 })];
  expect(await s.admin("PATCH", path, { status: "active" })).toMatchObject({ status: 409, data: { error: expect.stringContaining("No permission") } });
  expect(await status()).toBe("inactive");
  expect((await s.admin("PATCH", path, { status: "active" })).status).toBe(200);
  expect(await status()).toBe("active");
  expect(s.state.sent.at(-1)!.url).toBe("https://graph.facebook.com/v26.0/777/subscribed_apps");
});

const worker = () => s.call("POST", "/worker", undefined, { authorization: "Bearer worker-secret" });
const number = (extra: object = {}) => Response.json({ display_phone_number: "+1 555", verified_name: "Test", quality_rating: "GREEN", ...extra });
const token = (extra: object = {}) => Response.json({ data: { is_valid: true, expires_at: 0, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"], ...extra } });

test("the health of a number shows when its token ends, and the team hears about it once", async () => {
  const id7 = await s.connect(s.eib, "70000007", "888");
  await s.sql`update studio.channels set checked_at = now() where id <> ${id7}`;
  const mine = async () => (await s.admin("GET", `/businesses/${s.eib}/channels`)).data.channels.find((c: any) => c.id === id7);
  const due = async (...replies: Response[]) => { s.state.sent = []; s.state.emails = []; s.state.sendReplies = replies; await s.sql`update studio.channels set checked_at = null where id = ${id7}`; await worker(); };

  await due(number(), token());
  expect(s.state.sent[1]).toMatchObject({ url: expect.stringContaining("/debug_token?input_token=token-70000007"), headers: { authorization: "Bearer 888|meta-app-secret" } });
  expect(await mine()).toMatchObject({ health: "ok", token_lasts: true, token_expires_at: null });
  s.state.sent = []; await worker();
  expect(s.state.sent).toHaveLength(0); // Not again within the hour.

  const soon = Math.floor(Date.now() / 1000) + 3600;
  await due(number(), token({ expires_at: soon }));
  expect(await mine()).toMatchObject({ health: "warning", token_lasts: false, token_expires_at: new Date(soon * 1000).toISOString() });
  expect(s.state.emails).toMatchObject([{ subject: "Eat in Budget: WhatsApp needs attention", text: expect.stringContaining("access token ends on") }]);
  await due(number(), token({ expires_at: soon }));
  expect(s.state.emails).toHaveLength(0);

  await due(Response.json({ error: { code: 190, message: "Session has expired" } }, { status: 401 }));
  expect(await mine()).toMatchObject({ health: "error", health_detail: expect.stringContaining("expired") });
  expect((await s.admin("GET", "/overview")).data.businesses.find((b: any) => b.id === s.eib).whatsapp_problems).toBe(1);
  await due(number(), token({ scopes: ["whatsapp_business_messaging"] }));
  expect((await mine()).health_detail).toContain("whatsapp_business_management");
  expect(JSON.stringify(await mine())).not.toContain("token-70000007");

  await due(number(), token());
  s.state.sendReplies = [Response.json({ error: { code: 190, message: "x" } }, { status: 401 })];
  await s.incoming(id7, whatsapp("70000007", text(id(), "x", person()))); await s.settle();
  expect((await s.sql`select health_ok from studio.channels where id = ${id7}`)[0].health_ok).not.toBeNull();
  await s.admin("PATCH", `/businesses/${s.eib}/channels/${id7}`, { status: "inactive" });
});

test("the owner's own reply in the WhatsApp Business app silences the AI", async () => {
  const from = person();
  await s.incoming(eib, whatsapp(EIB, text(id(), "hello", from))); await s.settle();
  const echo = { object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "smb_message_echoes", value: { metadata: { phone_number_id: EIB }, message_echoes: [{ from: "1555", to: from, id: "wamid.echo.1", type: "text", text: { body: "I will call you." } }] } }] }] };
  await s.incoming(eib, echo); await s.incoming(eib, echo);
  s.state.sent = [];
  await s.incoming(eib, whatsapp(EIB, text(id(), "thanks", from))); await s.settle();
  expect(s.state.sent).toHaveLength(0);
  const rows = await s.sql`select m.author, m.body, c.status, c.assigned_to from studio.messages m join studio.conversations c on c.id = m.conversation_id join studio.contacts t on t.id = c.contact_id where t.external_id = ${from} and m.author = 'staff'`;
  expect(rows).toMatchObject([{ body: "I will call you.", status: "human", assigned_to: "WhatsApp Business app" }]);
});

test("signup for a number on the WhatsApp Business app saves it switched off", async () => {
  const path = `/businesses/${s.eib}/signup`;
  const form = { code: "code-from-meta", waba_id: "999111" };
  expect((await s.admin("POST", path, form)).status).toBe(409); // Not set up on the platform.
  s.deps.signup = metaSignup("888", "platform-secret", "42", "v26.0", s.fetcher);
  s.state.sendReplies = [Response.json({ access_token: "client-token" }), Response.json({ data: [{ id: "80000008", display_phone_number: "+92 300", is_on_biz_app: false }] })];
  expect(await s.admin("POST", path, form)).toMatchObject({ status: 502, data: { error: expect.stringContaining("Meta listed 0") } });
  s.state.sendReplies = [Response.json({ access_token: "client-token" }), Response.json({ data: [{ id: "80000008", display_phone_number: "+92 300", is_on_biz_app: true }] })];
  const { data } = await s.admin("POST", path, form);
  const row = async () => (await s.sql`select status, is_test, onboarding, app_id, waba_id from studio.channels where id = ${data.id}`)[0];
  expect(await row()).toEqual({ status: "inactive", is_test: false, onboarding: "coexistence", app_id: "888", waba_id: "999111" });
  expect((await s.admin("PATCH", `/businesses/${s.eib}/channels/${data.id}`, { status: "active" })).status).toBe(409); // Real numbers stay blocked.
  expect(s.state.sent.some((c) => /register|deregister/.test(c.url))).toBe(false);

  // The owner can end it from their phone.
  await s.sql`update studio.channels set status = 'active' where id = ${data.id}`;
  const removed = (account: string) => ({ object: "whatsapp_business_account", entry: [{ id: account, changes: [{ field: "account_update", value: { event: "PARTNER_REMOVED" } }] }] });
  await s.incoming(eib, removed("999111"));
  expect((await row()).status).toBe("active"); // Another app cannot switch it off.
  await s.incoming(data.id, removed("999111"), "platform-secret");
  expect((await row()).status).toBe("inactive");
  s.deps.signup = null;
});
