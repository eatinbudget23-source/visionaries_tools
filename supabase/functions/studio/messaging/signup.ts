/**
 * Meta's Embedded Signup for a number that stays on the WhatsApp Business app (Coexistence).
 * Prepared, but never run against Meta: it needs Meta's approval as a Tech Provider first.
 */
export interface MetaSignup {
  /** Public values that the browser needs to open Meta's window. */
  appId: string;
  configId: string;
  graphVersion: string;
  /** Turns the code from Meta's window into the client's access token, and finds the client's number. */
  connect(code: string, accountId: string): Promise<SignupResult>;
}

export type SignupResult =
  | { ok: true; accessToken: string; appSecret: string; phoneNumberId: string; displayNumber: string }
  | { ok: false; detail: string };

export function metaSignup(appId: string, appSecret: string, configId: string, graphVersion = "v26.0", fetcher: typeof fetch = fetch): MetaSignup {
  const get = async (path: string, token = ""): Promise<{ detail: string; data: Record<string, unknown> }> => {
    const res = await fetcher(`https://graph.facebook.com/${graphVersion}/${path}`, {
      method: "GET", headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    const data = await res?.json().catch(() => ({})) ?? {};
    return { detail: res?.ok ? "" : `Meta refused: ${String(data.error?.message ?? "no answer").slice(0, 300)}`, data };
  };

  return {
    appId, configId, graphVersion,
    async connect(code, accountId) {
      const exchange = await get(`oauth/access_token?${new URLSearchParams({ client_id: appId, client_secret: appSecret, code })}`);
      const accessToken = exchange.data.access_token;
      if (typeof accessToken !== "string") return { ok: false, detail: exchange.detail || "Meta sent no access token." };
      const { detail, data } = await get(`${accountId}/phone_numbers?fields=id,display_phone_number,is_on_biz_app`, accessToken);
      if (detail) return { ok: false, detail };
      const numbers = (Array.isArray(data.data) ? data.data : []).filter((n) => n?.is_on_biz_app === true && /^\d+$/.test(String(n.id)));
      if (numbers.length !== 1) return { ok: false, detail: `Expected one number from the WhatsApp Business app, but Meta listed ${numbers.length}.` };
      return { ok: true, accessToken, appSecret, phoneNumberId: String(numbers[0].id), displayNumber: String(numbers[0].display_phone_number ?? "") };
    },
  };
}
