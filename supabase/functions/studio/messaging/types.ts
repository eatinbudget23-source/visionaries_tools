/** Every WhatsApp provider implements this. The rest of the backend never talks to a provider directly. */
export interface MessagingProvider {
  /** Secrets a channel needs before it can be switched on. */
  readonly requiredSecrets: readonly SecretKind[];
  /** Answers a provider's GET check of the webhook address, if it makes one. */
  verifySubscription?(url: URL, secrets: Secrets): Promise<string | null>;
  /** Proves that a webhook call really came from the provider. */
  authenticate(headers: Headers, rawBody: Uint8Array, secrets: Secrets): Promise<boolean>;
  parse(payload: unknown): WebhookBatch[];
  /** Asks the provider about the number, to prove that the saved credentials work. Sends nothing. */
  check?(channel: { phoneNumberId: string }, secrets: Secrets): Promise<{ ok: boolean; detail: string }>;
  sendText(channel: { phoneNumberId: string }, to: string, body: string, secrets: Secrets): Promise<SendResult>;
}

export type SecretKind = "access_token" | "app_secret" | "verify_token" | "api_key" | "webhook_token";
export type Secrets = Partial<Record<SecretKind, string>>;

export interface WebhookBatch {
  phoneNumberId: string;
  messages: InboundMessage[];
  statuses: DeliveryStatus[];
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
