import { hmacSha256, safeEqual } from "../crypto.ts";
import { disconnectedAccounts, parseCloudApi, postText } from "./cloudApi.ts";
import type { CheckResult, MessagingProvider, ProviderAccount, Secrets } from "./types.ts";

/** Direct connection to Meta's WhatsApp Cloud API. */
export function metaProvider(graphVersion = "v26.0", fetcher: typeof fetch = fetch): MessagingProvider {
  const graph = async (method: string, path: string, secrets: Secrets): Promise<CheckResult & { data: Record<string, unknown> }> => {
    const res = await fetcher(`https://graph.facebook.com/${graphVersion}/${path}`, {
      method,
      headers: { authorization: `Bearer ${secrets.access_token ?? ""}` },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res) return { ok: false, detail: "Meta did not answer. Please try again.", data: {} };
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, detail: res.ok ? "" : `Meta refused: ${String(data.error?.message ?? `HTTP ${res.status}`).slice(0, 300)}`, data };
  };

  /** Asks Meta when the access token ends and what it may do. */
  const inspect = async (channel: ProviderAccount, secrets: Secrets): Promise<{ problem: string; tokenExpiresAt?: Date | "never" }> => {
    const asker = channel.appId && secrets.app_secret ? `${channel.appId}|${secrets.app_secret}` : secrets.access_token;
    const { ok, data } = await graph("GET", `debug_token?input_token=${encodeURIComponent(secrets.access_token ?? "")}`, { access_token: asker });
    const token = (data.data ?? {}) as { is_valid?: boolean; expires_at?: number; scopes?: string[] };
    if (!ok || token.is_valid === undefined) return { problem: "" }; // The number itself was read, so the token works.
    const tokenExpiresAt = token.expires_at === 0 ? "never" as const : token.expires_at ? new Date(token.expires_at * 1000) : undefined;
    if (!token.is_valid) return { problem: "The access token is no longer valid. Save a new one.", tokenExpiresAt };
    const lacking = token.scopes ? ["whatsapp_business_messaging", "whatsapp_business_management"].filter((s) => !token.scopes!.includes(s)) : [];
    return { problem: lacking.length ? `The access token lacks a permission: ${lacking.join(", ")}.` : "", tokenExpiresAt };
  };

  return {
    requiredSecrets: ["access_token", "app_secret", "verify_token"],

    async verifySubscription(url, secrets) {
      const token = url.searchParams.get("hub.verify_token") ?? "";
      if (url.searchParams.get("hub.mode") !== "subscribe" || !secrets.verify_token) return null;
      return (await safeEqual(token, secrets.verify_token)) ? url.searchParams.get("hub.challenge") : null;
    },

    async authenticate(headers, rawBody, secrets) {
      const signature = headers.get("x-hub-signature-256") ?? "";
      if (!secrets.app_secret || !signature.startsWith("sha256=")) return false;
      return safeEqual(signature.slice(7).toLowerCase(), await hmacSha256(secrets.app_secret, rawBody));
    },

    parse: parseCloudApi,
    disconnected: disconnectedAccounts,

    async check(channel, secrets) {
      const fields = `display_phone_number,verified_name,quality_rating${channel.coexistence ? ",is_on_biz_app" : ""}`;
      const number = await graph("GET", `${channel.phoneNumberId}?fields=${fields}`, secrets);
      if (!number.ok) {
        const ended = (number.data.error as { code?: number } | undefined)?.code === 190;
        return { ok: false, detail: ended ? "The access token has expired or is wrong. Save a new one." : number.detail };
      }
      const { problem, tokenExpiresAt } = await inspect(channel, secrets);
      const connected = `Connected to ${number.data.display_phone_number ?? "the number"}, ${number.data.verified_name ?? "no display name yet"}.`;
      if (problem) return { ok: false, detail: `${connected} ${problem}`, tokenExpiresAt };
      if (number.data.quality_rating === "RED") return { ok: false, detail: `${connected} Meta rates its message quality as low, so it may limit the number.`, tokenExpiresAt };
      if (channel.coexistence && number.data.is_on_biz_app === false) return { ok: false, detail: `${connected} It is no longer linked to the WhatsApp Business app.`, tokenExpiresAt };
      if (!channel.accountId) return { ok: true, detail: connected, tokenExpiresAt };
      const apps = await graph("GET", `${channel.accountId}/subscribed_apps`, secrets);
      if (!apps.ok) return { ok: false, detail: `${connected} The WhatsApp account could not be read. ${apps.detail}`, tokenExpiresAt };
      const subscribed = Array.isArray(apps.data.data) && apps.data.data.length > 0;
      if (!subscribed && channel.active) return { ok: false, detail: `${connected} Meta does not deliver its messages to your app. Turn the number off and on again.`, tokenExpiresAt };
      return { ok: true, detail: `${connected} ${subscribed ? "Meta delivers its messages to your app." : "Turn it on to start receiving messages."}`, tokenExpiresAt };
    },

    async subscribe(channel, secrets) {
      if (!channel.accountId) return { ok: true, detail: "" };
      const { ok, detail } = await graph("POST", `${channel.accountId}/subscribed_apps`, secrets);
      return { ok, detail };
    },

    sendText: (channel, to, body, secrets) =>
      postText(
        fetcher,
        `https://graph.facebook.com/${graphVersion}/${channel.phoneNumberId}/messages`,
        { authorization: `Bearer ${secrets.access_token ?? ""}` },
        to,
        body,
      ),
  };
}
