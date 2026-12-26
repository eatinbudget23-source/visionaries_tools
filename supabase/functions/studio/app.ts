import { safeEqual } from "./crypto.ts";
import { type Deps, logError } from "./deps.ts";
import { drainJobs } from "./engine/reply.ts";
import { HttpError, json } from "./http.ts";
import { admin } from "./routes/admin.ts";
import { publicChat } from "./routes/public.ts";
import { webhook } from "./routes/webhook.ts";

/** One function serves everything: /webhook, /chat, /admin and /worker. */
export async function handle(req: Request, deps: Deps): Promise<Response> {
  const path = new URL(req.url).pathname.replace(/^\/studio(?=\/|$)/, "");
  const [, area, rest = ""] = /^\/(\w+)(\/.*)?$/.exec(path) ?? [];
  try {
    if (area === "webhook") return await webhook(req, deps, rest.slice(1));
    if (area === "chat") return await publicChat(req, deps, rest);
    if (area === "admin") return await admin(req, deps, rest);
    if (area === "worker" && req.method === "POST") {
      const given = req.headers.get("authorization") ?? "";
      const { secret } = await deps.db.system(async (tx) => (await tx<{ secret: string }[]>`select secret from studio.worker`)[0]);
      if (!(await safeEqual(given, `Bearer ${secret}`))) throw new HttpError(403, "Forbidden");
      return json({ jobs: await drainJobs(deps) });
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    await logError(deps.db, null, area ?? "app", error);
    return json({ error: "Something went wrong" }, 500);
  }
}
