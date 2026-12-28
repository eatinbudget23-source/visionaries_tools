import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { DASHBOARD, draft, studio } from "./setup.ts";

let s: Awaited<ReturnType<typeof studio>>;
beforeAll(async () => { s = await studio("t_chat"); await s.approve(s.eib, "Free seller plan commission"); });
afterAll(() => s.stop());
beforeEach(async () => { s.state.drafts = [draft()]; s.state.aiCalls = []; await s.sql`delete from studio.rate_counters`; });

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

test("an order request goes to the team while the AI answers other questions", async () => {
  await s.settle(); // Alerts from the test before this one.
  s.state.emails = [];
  const chat = await s.chat(s.eib);
  const inbox = async () => (await s.agent("GET", `/businesses/${s.eib}/conversations?filter=waiting`)).data[0];
  s.state.drafts = [
    draft({ request_type: "order_status", reply: "Please share your order number." }),
    draft({ request_type: "order_status", reply: "Thank you.", order_number: "7788" }),
    draft({ request_type: "seller_registration", reply: "Happy to help you register.", order_number: "7788" }),
    draft({ request_type: "order_status", reply: "The team has it and will reply here.", order_number: "7788", handover: true }),
    draft({ request_type: "refund", reply: "Thank you.", order_number: "9900" }),
  ];
  await chat.say("where is my order");
  expect(last(await chat.say("7788")).body).toMatch(/^Thank you\.\n\nYour request about order 7788 has been sent to our support team\. Your ticket number is T-\d+\./); // Even though the model did not ask for it.
  expect(await inbox()).toMatchObject({ reason: "order_status", order_number: "7788", status: "waiting", ai_paused: false });

  expect(last(await chat.say("I want to register")).body).toBe("Happy to help you register.");
  expect(s.state.aiCalls.at(-1)!.messages[0].content).toMatch(/T-\d+: order_status, order 7788, waiting for the team/);
  expect(last(await chat.say("any news on 7788?")).body).toBe("The team has it and will reply here."); // Not announced twice.
  await chat.say("refund 9900 please");
  await s.settle();
  const { id } = await inbox();
  const open = async () => (await s.agent("GET", `/businesses/${s.eib}/conversations/${id}`)).data.handovers.filter((h: any) => h.status !== "resolved");
  expect((await open()).map((h: any) => [h.reason, h.order_number])).toEqual([["refund", "9900"], ["order_status", "7788"]]);
  expect(s.state.emails.map((e) => e.subject)).toEqual([expect.stringMatching(/\(order status, T-\d+\)$/), expect.stringMatching(/\(refund, T-\d+\)$/)]);
  expect(s.state.emails[0].to).toEqual(["agent@test.example"]);

  for (const h of await open()) await s.agent("POST", `/businesses/${s.eib}/tickets/${h.id}/resolve`, {});
  expect((await s.agent("GET", `/businesses/${s.eib}/conversations/${id}`)).data.conversation.status).toBe("open");
});

test("the AI is silent while a person has the chat, then answers what was missed", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [draft({ request_type: "human_request", reply: "Of course." })];
  expect((await chat.say("I want a person")).data.with_team).toBe(false);
  const { id } = (await s.agent("GET", `/businesses/${s.eib}/conversations?filter=waiting`)).data[0];
  const path = `/businesses/${s.eib}/conversations/${id}`;
  await s.agent("POST", `${path}/take-over`);
  expect(last(await chat.read())).toMatchObject({ author: "assistant", body: expect.stringContaining("has joined this chat") });
  const calls = s.state.aiCalls.length;
  expect((await chat.say("hello?")).data.with_team).toBe(true);
  expect(s.state.aiCalls).toHaveLength(calls);
  await s.agent("POST", `${path}/reply`, { text: "Your rider is calling you." });
  expect(last(await chat.read())).toMatchObject({ author: "staff", body: "Your rider is calling you." });
  await chat.say("how do I register?");
  s.state.drafts = [draft({ reply: "Here is how." })];
  await s.agent("POST", `${path}/resume`); await s.settle();
  expect(last(await chat.read()).body).toBe("Here is how.");
  const full = (await s.agent("GET", path)).data;
  expect(full.conversation).toMatchObject({ status: "waiting", ai_paused: false }); // The request is still open.
  expect(full.handovers[0]).toMatchObject({ status: "open", handled_by: null });
});

test("the AI takes a chat back after staff were inactive, if the agent is set to do so", async () => {
  const chat = await s.chat(s.eib);
  await chat.say("hi");
  const [{ id }] = await s.sql`select id from studio.conversations order by created_at desc limit 1`;
  await s.agent("POST", `/businesses/${s.eib}/conversations/${id}/take-over`);
  s.state.drafts = [draft({ reply: "I am back." })];
  await chat.say("anyone there?");
  const work = async (idle: string) => {
    await s.sql`update studio.conversations set paused_at = now() - ${idle}::interval where id = ${id}`;
    await s.call("POST", "/worker", undefined, { authorization: "Bearer worker-secret" });
    return last(await chat.read()).body;
  };
  expect(await work("3 days")).toBe("anyone there?"); // Off unless someone turns it on.
  expect((await s.admin("PATCH", `/businesses/${s.eib}`, { resume_after_minutes: 60 })).status).toBe(200);
  expect(await work("59 minutes")).toBe("anyone there?");
  expect(await work("61 minutes")).toBe("I am back.");

  // Anything but a person's takeover stays paused until staff resume it.
  const staysPaused = async () => {
    const calls = s.state.aiCalls.length;
    await work("61 minutes");
    const [{ ai_paused }] = await s.sql`select ai_paused from studio.conversations where id = ${id}`;
    return ai_paused && s.state.aiCalls.length === calls;
  };
  const pausedFor = (reason: string | null, optedOut = false) => s.sql`update studio.conversations set ai_paused = true, paused_for = ${reason}, opted_out = ${optedOut} where id = ${id}`;
  await pausedFor("human", true); // The customer wrote STOP before a person took over.
  expect(await staysPaused()).toBe(true);
  await pausedFor(null);
  expect(await staysPaused()).toBe(true);
  await s.admin("PATCH", `/businesses/${s.eib}`, { monthly_limit_usd: 0 });
  await pausedFor("human"); // Over the limit now.
  expect(await staysPaused()).toBe(true);
  await pausedFor(null);
  await s.agent("POST", `/businesses/${s.eib}/conversations/${id}/resume`); await s.settle();
  await chat.say("one more thing"); // The limit pauses the chat and opens a ticket.
  expect((await s.sql`select ai_paused, paused_for from studio.conversations where id = ${id}`)[0]).toEqual({ ai_paused: true, paused_for: "limit" });
  await s.admin("PATCH", `/businesses/${s.eib}`, { monthly_limit_usd: 5 });
  expect(await staysPaused()).toBe(true);
  await s.agent("POST", `/businesses/${s.eib}/conversations/${id}/take-over`); // Its limit ticket is still not resolved.
  expect(await staysPaused()).toBe(true);
  await s.sql`update studio.handovers set status = 'resolved', resolved_at = now() where conversation_id = ${id}`;
  expect(await staysPaused()).toBe(false);
  await s.admin("PATCH", `/businesses/${s.eib}`, { resume_after_minutes: null });
});

test("staff taking over while the AI is thinking stops its reply", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [async () => {
    const [c] = await s.sql`select id from studio.conversations order by created_at desc limit 1`;
    await s.agent("POST", `/businesses/${s.eib}/conversations/${c.id}/take-over`);
    return draft({ reply: "Too late" });
  }];
  const reply = await chat.say("hi");
  expect(reply.data.messages.map((m: any) => m.body)).toEqual(["hi", expect.stringContaining("has joined this chat")]);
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

test("a missing fact alerts the team while the AI goes on", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [draft({ reply: "I'll check that with the team. What's your name?", handover: true, handover_reason: "Payout days unknown" })];
  expect((await chat.say("When are payouts?")).data.with_team).toBe(false);
  s.state.drafts = [draft({ reply: "Thanks, Sara!", lead_kind: "seller", lead_fields: [{ key: "name", value: "Sara" }] })];
  expect(last(await chat.say("Sara")).body).toBe("Thanks, Sara!");
  const waiting = async () => (await s.agent("GET", `/businesses/${s.eib}/conversations?filter=waiting`)).data[0];
  expect(await waiting()).toMatchObject({ reason: "unanswered_question", status: "waiting", ai_paused: false });

});

test("a ticket has a number, a status the customer can ask for, and an outcome", async () => {
  const chat = await s.chat(s.eib);
  const tickets = async (show = "open") => (await s.agent("GET", `/businesses/${s.eib}/tickets?show=${show}`)).data.tickets;
  s.state.drafts = [draft({ request_type: "refund", reply: "Shukriya.", order_number: "5150", language: "roman_ur" })];
  expect(last(await chat.say("mera refund chahiye order 5150 ka")).body).toMatch(/ticket number T-\d+ hai/);
  const ticket = (await tickets()).find((t: any) => t.order_number === "5150");
  s.state.drafts = [draft({ request_type: "refund", reply: `Ticket T-${ticket.number} team ke paas hai.`, order_number: "5150", language: "roman_ur" })];
  expect(last(await chat.say("mera ticket kahan hai?")).body).toBe(`Ticket T-${ticket.number} team ke paas hai.`); // A listed ticket number may be stated.

  const path = `/businesses/${s.eib}/tickets/${ticket.id}`;
  expect((await s.agent("POST", `${path}/resolve`, { note: "Rs 500 sent to your account.", tell: true })).data).toEqual({ ok: true, problem: "" });
  expect(last(await chat.read()).body).toBe(`Aap ka ticket T-${ticket.number} resolve kar diya gaya hai. Agar koi baat baqi ho to yahin likh dein.\n\nRs 500 sent to your account.`);
  expect((await tickets("resolved")).find((t: any) => t.id === ticket.id)).toMatchObject({ status: "resolved", handled_by: "agent@test.example", resolution: "Rs 500 sent to your account." });
  expect((await s.agent("POST", `${path}/resolve`, {})).status).toBe(404);

  // Asking about a resolved ticket opens nothing new. Saying that it is not solved does.
  await chat.say("5150 ka ticket ho gaya kya?");
  expect(s.state.aiCalls.at(-1)!.messages[0].content).toContain("order 5150, resolved by the team");
  expect((await tickets()).filter((t: any) => t.order_number === "5150")).toHaveLength(0);
  s.state.drafts = [draft({ request_type: "refund", reply: "Maazrat.", order_number: "5150", handover: true, language: "roman_ur" })];
  await chat.say("paise nahi mile mujhe abhi tak");
  const again = (await tickets()).find((t: any) => t.order_number === "5150");
  expect(again.number).toBeGreaterThan(ticket.number);
  expect((await s.agent("POST", `${path}/reopen`)).status).toBe(409);
  await s.agent("POST", `/businesses/${s.eib}/tickets/${again.id}/resolve`, {});
  expect((await s.agent("POST", `${path}/reopen`)).status).toBe(200);
  expect((await s.sql`select status from studio.conversations where id = ${ticket.conversation_id}`)[0].status).toBe("waiting");
  expect((await s.as("nobody@test.example")("GET", `/businesses/${s.eib}/tickets`)).status).toBe(403);
});

test("a short answer does not change the language of the chat", async () => {
  const chat = await s.chat(s.eib);
  s.state.drafts = [draft({ language: "ar", reply: "ما رقم طلبك؟" })];
  await chat.say("أين طلبي؟");
  s.state.drafts = [draft({ language: "en", reply: "You're welcome." }), draft({ language: "ar", reply: "على الرحب والسعة." })];
  expect(last(await chat.say("ok")).body).toBe("على الرحب والسعة.");
  expect(s.state.aiCalls.at(-1)!.messages[0].content).toContain('"language_so_far":"ar"');
  // The notice follows the chat, although the model called a bare number English.
  s.state.drafts = [draft({ language: "en", request_type: "order_status", order_number: "7788", reply: "شكرًا لك." })];
  expect(last(await chat.say("7788")).body).toMatch(/رقم التذكرة T-\d+/);
  s.state.drafts = [draft({ reply: "Yes, it is free." , used_entries: ["K1"] })];
  expect(last(await chat.say("I would like to register as a seller")).body).toBe("Yes, it is free.");
  expect((await s.sql`select language from studio.conversations order by created_at desc limit 1`)[0].language).toBe("en");
});
