import { hmacSha256, safeEqual } from "../crypto.ts";
import { parseCloudApi, postText } from "./cloudApi.ts";
import type { CheckResult, MessagingProvider, Secrets } from "./types.ts";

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

    async check(channel, secrets) {
      const number = await graph("GET", `${channel.phoneNumberId}?fields=display_phone_number,verified_name`, secrets);
      if (!number.ok) return number;
      const connected = `Connected to ${number.data.display_phone_number ?? "the number"}, ${number.data.verified_name ?? "no display name yet"}.`;
      if (!channel.accountId) return { ok: true, detail: connected };
      const apps = await graph("GET", `${channel.accountId}/subscribed_apps`, secrets);
      if (!apps.ok) return { ok: false, detail: `${connected} The WhatsApp account could not be read. ${apps.detail}` };
      const subscribed = Array.isArray(apps.data.data) && apps.data.data.length > 0;
      return { ok: true, detail: `${connected} ${subscribed ? "Meta delivers its messages to your app." : "Turn it on to start receiving messages."}` };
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
