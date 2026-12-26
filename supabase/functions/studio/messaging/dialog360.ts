import { safeEqual } from "../crypto.ts";
import { parseCloudApi, postText } from "./cloudApi.ts";
import type { MessagingProvider } from "./types.ts";

/**
 * 360dialog connector. Prepared but never run against a real 360dialog account.
 * 360dialog does not document a signature, so its webhook must be registered with a custom
 * `Authorization: Bearer <webhook_token>` header, which is checked here.
 */
export function dialog360Provider(fetcher: typeof fetch = fetch): MessagingProvider {
  return {
    requiredSecrets: ["api_key", "webhook_token"],

    async authenticate(headers, _rawBody, secrets) {
      const header = headers.get("authorization") ?? "";
      return !!secrets.webhook_token && (await safeEqual(header, `Bearer ${secrets.webhook_token}`));
    },

    parse: parseCloudApi,

    sendText: (_channel, to, body, secrets) =>
      postText(fetcher, "https://waba-v2.360dialog.io/messages", { "d360-api-key": secrets.api_key ?? "" }, to, body),
  };
}
