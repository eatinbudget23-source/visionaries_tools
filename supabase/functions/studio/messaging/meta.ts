import { hmacSha256, safeEqual } from "../crypto.ts";
import { parseCloudApi, postText } from "./cloudApi.ts";
import type { MessagingProvider } from "./types.ts";

/** Direct connection to Meta's WhatsApp Cloud API. */
export function metaProvider(graphVersion = "v26.0", fetcher: typeof fetch = fetch): MessagingProvider {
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
      const res = await fetcher(`https://graph.facebook.com/${graphVersion}/${channel.phoneNumberId}?fields=display_phone_number,verified_name`, {
        headers: { authorization: `Bearer ${secrets.access_token ?? ""}` },
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      if (!res) return { ok: false, detail: "Meta did not answer. Please try again." };
      const data = await res.json().catch(() => ({}));
      return res.ok
        ? { ok: true, detail: `Connected to ${data.display_phone_number ?? "the number"}, ${data.verified_name ?? "no display name yet"}` }
        : { ok: false, detail: `Meta refused: ${String(data.error?.message ?? `HTTP ${res.status}`).slice(0, 300)}` };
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
