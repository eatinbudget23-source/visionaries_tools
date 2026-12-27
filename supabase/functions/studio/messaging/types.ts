/** Every WhatsApp provider implements this. The rest of the backend never talks to a provider directly. */
export interface MessagingProvider {
  /** Secrets a channel needs before it can be switched on. */
  readonly requiredSecrets: readonly SecretKind[];
  /** Answers a provider's GET check of the webhook address, if it makes one. */
  verifySubscription?(url: URL, secrets: Secrets): Promise<string | null>;
  /** Proves that a webhook call really came from the provider. */
  authenticate(headers: Headers, rawBody: Uint8Array, secrets: Secrets): Promise<boolean>;
  parse(payload: unknown): WebhookBatch[];
  /** Account IDs that the business disconnected from our app. */
  disconnected?(payload: unknown): string[];
  /** Asks the provider about the number, to prove that the saved credentials work. Sends nothing. */
  check?(channel: ProviderAccount, secrets: Secrets): Promise<CheckResult>;
  /** Asks the provider to deliver the account's messages to our app. Runs when a number is switched on. */
  subscribe?(channel: ProviderAccount, secrets: Secrets): Promise<CheckResult>;
  sendText(channel: { phoneNumberId: string }, to: string, body: string, secrets: Secrets): Promise<SendResult>;
}

export interface ProviderAccount {
  phoneNumberId: string;
  /** Meta calls it the WhatsApp Business Account ID. Empty when it was not entered. */
  accountId: string;
  /** Lets the provider look up the access token as the app itself. May be empty. */
  appId?: string;
  /** The number is also in use on the WhatsApp Business app. */
  coexistence?: boolean;
  /** The number is switched on here, so the provider should be delivering its messages. */
  active?: boolean;
}

export interface CheckResult {
  ok: boolean;
  detail: string;
  /** When the access token ends. "never" for one that lasts, undefined when the provider did not say. */
  tokenExpiresAt?: Date | "never";
}

export type SecretKind = "access_token" | "app_secret" | "verify_token" | "api_key" | "webhook_token";
export type Secrets = Partial<Record<SecretKind, string>>;

export interface WebhookBatch {
  phoneNumberId: string;
  messages: InboundMessage[];
  statuses: DeliveryStatus[];
  /** What the business itself wrote in the WhatsApp Business app, when a number is used in both places. */
  echoes: BusinessMessage[];
}

export interface BusinessMessage {
  id: string;
  to: string;
  text: string;
}

export interface InboundMessage {
  id: string;
  from: string;
  name: string;
  kind: string;
  text: string;
}

export interface DeliveryStatus {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  error?: string;
}

export type SendResult =
  | { ok: true; id: string }
  /** `retry`: the provider refused and may accept later. `unknown`: it may have been sent, so never resend. */
  | { ok: false; outcome: "retry" | "rejected" | "unknown"; error: string };
