// Meta's Embedded Signup window for a number on the WhatsApp Business app. Never run against Meta yet.
export interface SignupConfig { app_id: string; config_id: string; graph_version: string }

interface FacebookSdk {
  init(options: object): void;
  login(done: (response: { authResponse?: { code?: string } | null }) => void, options: object): void;
}
declare global { interface Window { FB?: FacebookSdk } }

async function sdk(config: SignupConfig): Promise<FacebookSdk> {
  if (!window.FB) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://connect.facebook.net/en_US/sdk.js";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Meta's window could not be loaded. A browser extension may block it."));
      document.head.append(script);
    });
  }
  window.FB!.init({ appId: config.app_id, version: config.graph_version, autoLogAppEvents: false, xfbml: false });
  return window.FB!;
}

/** Opens Meta's window. Returns null when the person closes it without finishing. */
export async function openSignup(config: SignupConfig): Promise<{ code: string; waba_id: string } | null> {
  const fb = await sdk(config);
  let account = "";
  const listen = (event: MessageEvent) => {
    if (!/^https:\/\/([a-z0-9-]+\.)*facebook\.com$/.test(event.origin)) return;
    try {
      const message = JSON.parse(event.data);
      if (message.type === "WA_EMBEDDED_SIGNUP" && message.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") account = String(message.data?.waba_id ?? "");
    } catch { /* Meta's window also sends other messages. */ }
  };
  addEventListener("message", listen);
  try {
    const code = await new Promise<string | undefined>((resolve) => fb.login((r) => resolve(r.authResponse?.code), {
      config_id: config.config_id, response_type: "code", override_default_response_type: true,
      extras: { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" },
    }));
    return code && account ? { code, waba_id: account } : null;
  } finally {
    removeEventListener("message", listen);
  }
}
