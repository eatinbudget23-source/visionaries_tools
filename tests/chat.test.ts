import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { DASHBOARD, draft, studio } from "./setup.ts";

let s: Awaited<ReturnType<typeof studio>>;
beforeAll(async () => { s = await studio("t_chat"); await s.approve(s.eib, "Free seller plan commission"); });
afterAll(() => s.stop());
beforeEach(() => { s.state.drafts = [draft()]; s.state.aiCalls = []; });

const last = (r: { data: any }) => r.data.messages.at(-1);

test("a demo chat works without WhatsApp and keeps its context", async () => {
  const chat = await s.chat(s.eib);
  expect(chat.session.name).toBe("Eat in Budget");
  s.state.drafts = [draft({ reply: "Sure, commission is 12%.", used_entries: ["K1"], summary: "Asked about commission" }), draft({ reply: "You're welcome!" })];
  expect(last(await chat.say("What is the commission?")).body).toBe("Sure, commission is 12%.");
  await chat.say("Thanks");
  expect(s.state.aiCalls[0].system).toContain("[K1] (commission) Free seller plan commission");
  expect(s.state.aiCalls[0].system).not.toContain("Rs 250"); // Pending entries never reach the AI.
  expect(s.state.aiCalls[1].messages.map((m) => m.role)).toEqual(["user", "user", "assistant", "user"]);
  expect(s.state.aiCalls[1].messages[0].content).toContain("Asked about commission");
  expect(s.state.aiCalls[1].system).toBe(s.state.aiCalls[0].system); // Needed for caching.
});

test("a reply that breaks the rules is rewritten once, then handed to staff", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [draft({ reply: "Commission is 3%.", used_entries: ["K1"] }), draft({ reply: "Commission is 12%.", used_entries: ["K1"] })];
  expect(last(await chat.say("commission?")).body).toBe("Commission is 12%.");
  expect(s.state.aiCalls[1].messages.at(-1)!.content).toContain("no cited entry supports: 3");
  s.state.drafts = [draft({ reply: "Your refund is approved." })];
  const reply = await chat.say("mujhe refund chahiye, kab hai?");
  expect(last(reply).body).toMatch(/Hamari team/);
  expect(reply.data.with_team).toBe(false);
  const [handover] = await s.sql`select reason from studio.handovers order by created_at desc limit 1`;
  expect(handover.reason).toBe("answer_not_verified");
});

test("an order question is handed over once the order number is known", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [
    draft({ request_type: "order_status", reply: "Please share your order number." }),
    draft({ request_type: "order_status", reply: "Thanks, our team will check order 7788.", order_number: "7788" }),
  ];
  expect((await chat.say("where is my order")).data.with_team).toBe(false);
  expect((await chat.say("7788")).data.with_team).toBe(false); // Even though the model did not ask for it.
  const { data } = await s.agent("GET", `/businesses/${s.eib}/conversations?filter=waiting`);
  expect(data[0]).toMatchObject({ reason: "order_status", order_number: "7788", status: "waiting" });

  // The AI goes on with other questions, until a person takes over.
  s.state.drafts = [draft({ request_type: "seller_registration", reply: "Happy to help you register." })];
  expect(last(await chat.say("I want to register")).body).toBe("Happy to help you register.");
  s.state.drafts = [draft({ request_type: "refund", order_number: "9900", reply: "Passed to the team." })];
  await chat.say("refund 9900");
  const { data: [both] } = await s.agent("GET", `/businesses/${s.eib}/conversations?filter=waiting`);
  expect(both).toMatchObject({ reason: "order_status", details: expect.stringContaining("Also: refund 9900"), ai_paused: false });
  await s.agent("POST", `/businesses/${s.eib}/conversations/${data[0].id}/take-over`);
  const calls = s.state.aiCalls.length;
  await chat.say("hello?");
  expect(s.state.aiCalls).toHaveLength(calls);
  await s.agent("POST", `/businesses/${s.eib}/conversations/${data[0].id}/reply`, { text: "Your rider is calling you." });
  expect(last(await chat.read())).toMatchObject({ author: "staff", body: "Your rider is calling you." });
  await s.agent("POST", `/businesses/${s.eib}/conversations/${data[0].id}/resume`);
  s.state.drafts = [draft({ reply: "Glad to help!" })];
  expect((await chat.say("thank you")).data.with_team).toBe(false);
  const full = await s.agent("GET", `/businesses/${s.eib}/conversations/${data[0].id}`);
  expect(full.data.handovers[0]).toMatchObject({ status: "resolved", handled_by: "agent@test.example" });
});

test("staff taking over while the AI is thinking stops its reply", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [async () => {
    const [c] = await s.sql`select id from studio.conversations order by created_at desc limit 1`;
    await s.agent("POST", `/businesses/${s.eib}/conversations/${c.id}/take-over`);
    return draft({ reply: "Too late" });
  }];
  const reply = await chat.say("hi");
  expect(reply.data.messages.map((m: any) => m.body)).toEqual(["hi"]);
});

test("a seller lead is collected over several messages and then qualified", async () => {
  const chat = await s.chat(s.eib);
  const lead = (fields: Record<string, string>) => draft({ intent: "new_seller", request_type: "seller_registration", lead_kind: "seller", reply: "Thanks! What else?", lead_fields: Object.entries(fields).map(([key, value]) => ({ key, value })) });
  s.state.drafts = [lead({ name: "Sana", business_name: "Sana Bakes", phone: "123", salary: "x" }), lead({ phone: "0300 1234567", city: "Lahore", area: "Johar Town", category: "Bakery" })];
  await chat.say("I want to sell, I am Sana from Sana Bakes");
  const mine = async () => (await s.agent("GET", `/businesses/${s.eib}/leads`)).data[0];
  expect(await mine()).toMatchObject({ status: "collecting", data: { name: "Sana", business_name: "Sana Bakes" } }); // Bad phone and unknown field dropped.
  await chat.say("0300 1234567, Johar Town Lahore, bakery");
  expect(await mine()).toMatchObject({ status: "qualified", data: { city: "Lahore", phone: "0300 1234567" } });
  expect((await s.agent("GET", `/businesses/${s.visionaries}/leads`)).data).toEqual([]);
});

test("limits: length, session, day, inactive and expired links", async () => {
  const chat = await s.chat(s.eib, { session_message_limit: 2 });
  expect((await chat.say("x".repeat(1001))).status).toBe(400);
  await chat.say("one"); await chat.say("two");
  expect((await chat.say("three")).status).toBe(429);
  const daily = await s.chat(s.eib, { daily_message_limit: 1 });
  await daily.say("one");
  expect((await daily.say("two")).status).toBe(429);
  await s.admin("PATCH", `/businesses/${s.eib}/links/${daily.link.id}`, { active: false });
  expect((await daily.read()).status).toBe(401);
  const start = (token: string) => s.call("POST", "/chat/session", { token }, { origin: DASHBOARD });
  expect((await start(daily.link.token)).status).toBe(404);
  await s.admin("PATCH", `/businesses/${s.eib}/links/${daily.link.id}`, { active: true, expires_at: "2020-01-01T00:00:00Z" });
  expect((await start(daily.link.token)).status).toBe(404);
});

test("many messages in a minute are refused", async () => {
  const chat = await s.chat(s.eib);
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await chat.say(`m${i}`)).status);
  expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
  expect(codes[11]).toBe(429);
});

test("a widget only runs on the websites it was set up for", async () => {
  const { data: link } = await s.admin("POST", `/businesses/${s.eib}/links`, { kind: "widget", allowed_origins: ["https://eatinbudget.com"] });
  const start = (origin: string) => s.call("POST", "/chat/session", { token: link.token }, { origin });
  expect((await start("https://eatinbudget.com")).status).toBe(200);
  expect((await start("https://copycat.example")).status).toBe(403);
});

test("a session shows only its own messages and no internal details", async () => {
  const one = await s.chat(s.eib); const two = await s.chat(s.eib);
  await one.say("my private question");
  const seen = await two.read();
  expect(seen.data.messages).toEqual([]);
  expect(Object.keys((await one.read()).data.messages[0]).sort()).toEqual(["author", "body", "created_at", "seq"]);
});

test("the spending limit stops AI calls and brings in staff", async () => {
  const before = (await s.admin("GET", `/businesses/${s.eib}/usage`)).data.months[0];
  expect(before.cost_usd / before.events).toBeCloseTo((1000 * 0.1 + 2000 * 0.01 + 200 * 0.5) / 1e6, 9);
  await s.admin("PATCH", `/businesses/${s.eib}`, { monthly_limit_usd: 0 });
  const chat = await s.chat(s.eib);
  expect((await chat.say("hi")).data.with_team).toBe(true);
  expect(s.state.aiCalls).toHaveLength(0);
  await s.admin("PATCH", `/businesses/${s.eib}`, { monthly_limit_usd: 5 });
});

test("an AI outage is retried and then handed over", async () => {
  s.state.drafts = [new Error("overloaded")];
  const chat = await s.chat(s.eib);
  await chat.say("hi");
  for (let i = 0; i < 4; i++) {
    await s.sql`update studio.jobs set run_after = now() where status = 'queued'`;
    await s.call("POST", "/worker", undefined, { authorization: "Bearer worker-secret" });
  }
  expect((await s.sql`select reason from studio.handovers order by created_at desc limit 1`)[0].reason).toBe("assistant_problem");
  expect(s.state.aiCalls).toHaveLength(4);
  expect((await s.call("POST", "/worker", undefined, { authorization: "Bearer wrong" })).status).toBe(403);
});

test("a link stops opening new chats at its daily limit, even when the address changes", async () => {
  const { data: link } = await s.admin("POST", `/businesses/${s.eib}/links`, { kind: "demo", daily_message_limit: 2 });
  const open = (address: string) =>
    s.call("POST", "/chat/session", { token: link.token }, { origin: DASHBOARD, "x-forwarded-for": address });
  expect([(await open("1.1.1.1")).status, (await open("2.2.2.2")).status, (await open("3.3.3.3")).status]).toEqual([200, 200, 429]);
});

test("a missing fact alerts the team while the AI goes on, until something needs a person", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [draft({ reply: "I'll check that with the team. What's your name?", handover: true, handover_reason: "Payout days unknown" })];
  expect((await chat.say("When are payouts?")).data.with_team).toBe(false);
  s.state.drafts = [draft({ reply: "Thanks, Sara!", lead_kind: "seller", lead_fields: [{ key: "name", value: "Sara" }] })];
  expect(last(await chat.say("Sara")).body).toBe("Thanks, Sara!");
  const waiting = async () => (await s.agent("GET", `/businesses/${s.eib}/conversations?filter=waiting`)).data[0];
  expect(await waiting()).toMatchObject({ reason: "unanswered_question", status: "waiting", ai_paused: false });

  s.state.drafts = [draft({ request_type: "human_request", reply: "I'll pass this to the team." })];
  expect((await chat.say("I want to talk to a person")).data.with_team).toBe(false);
  expect(await waiting()).toMatchObject({ reason: "human_request", ai_paused: false });
});
