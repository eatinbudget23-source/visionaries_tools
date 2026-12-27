// Runs the backend on this computer: local Postgres, no Supabase, no WhatsApp, no real sign-in.
// Uses a real AI provider if its key is set. Otherwise a scripted stand-in answers.
// Never expose this server to a network: any email on the staff list can sign in without a password.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { anthropicProvider } from "../supabase/functions/studio/ai/anthropic.ts";
import { openaiProvider } from "../supabase/functions/studio/ai/openai.ts";
import type { AiProvider } from "../supabase/functions/studio/ai/types.ts";
import { handle } from "../supabase/functions/studio/app.ts";
import { connect } from "../supabase/functions/studio/db.ts";
import type { Deps } from "../supabase/functions/studio/deps.ts";
import { draft, freshDatabase } from "../tests/setup.ts";

const url = process.env.DATABASE_URL ?? (await freshDatabase("studio_dev"));
const db = connect(url);
await db.system((tx) => tx`insert into studio.staff (email, role) values ('admin@local.test', 'admin'), ('client@local.test', 'member') on conflict do nothing`);
await db.system((tx) => tx`insert into studio.members (email, client_id, role) select 'client@local.test', id, 'manager' from studio.clients where name = 'Eat in Budget' on conflict do nothing`);

const scripted: AiProvider = {
  generate: async ({ messages }) => {
    const text = messages.at(-1)!.content;
    const urdu = /[\u0600-\u06ff]/.test(text);
    const data = /order|refund|آرڈر/i.test(text)
      ? draft({ request_type: "order_status", order_number: /\d{3,}/.exec(text)?.[0] ?? "", language: urdu ? "ur" : "en", reply: urdu ? "براہ کرم اپنا آرڈر نمبر بھیج دیں۔" : "Please share your order number so our team can check it." })
      : /sell|register/i.test(text)
        ? draft({ intent: "new_seller", request_type: "seller_registration", lead_kind: "seller", lead_fields: [{ key: "name", value: "Sana" }, { key: "city", value: "Lahore" }], reply: "Great! You can register at https://eatinbudget.com/vendor-register/. What is your business name?" })
        : draft({ language: urdu ? "ur" : "en", reply: urdu ? "وعلیکم السلام! میں آپ کی کیا مدد کر سکتا ہوں؟" : "[Scripted reply] How can I help?" });
    return { data, usage: { input: 900, cachedInput: 1500, cacheWrite: 0, output: 150 } };
  },
};
const { ANTHROPIC_API_KEY, OPENAI_API_KEY } = process.env;
const deps: Deps = {
  db,
  ai: (provider) =>
    provider === "anthropic" && ANTHROPIC_API_KEY ? anthropicProvider(ANTHROPIC_API_KEY)
      : provider === "openai" && OPENAI_API_KEY ? openaiProvider(OPENAI_API_KEY)
      : scripted,
  messaging: Object.fromEntries(await Promise.all([
    import("../supabase/functions/studio/messaging/meta.ts").then((m) => ["meta", m.metaProvider()]),
    import("../supabase/functions/studio/messaging/dialog360.ts").then((m) => ["dialog360", m.dialog360Provider()]),
  ])),
  signup: null,
  verifyUser: async (email) => ({ id: createHash("md5").update(email).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-"), email }),
  createLogin: async () => "local-only",
  sendEmail: async (email) => console.log("Email", email),
  background: (work) => void work,
  settings: { dashboardOrigins: [process.env.DASHBOARD_ORIGIN ?? "http://localhost:5173"], dashboardUrl: "http://localhost:5173/", whatsappProduction: false, platformLimitUsd: 10, debounceMs: 1000 },
};

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const response = await handle(new Request(`http://localhost:8787${req.url}`, {
    method: req.method, headers: req.headers as Record<string, string>, body: chunks.length ? Buffer.concat(chunks) : undefined,
  }), deps);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(8787, "127.0.0.1", () => console.log("Studio API on http://localhost:8787, sign in as admin@local.test"));
