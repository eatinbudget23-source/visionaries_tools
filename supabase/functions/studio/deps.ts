import type { AiProvider } from "./ai/types.ts";
import type { Db } from "./db.ts";
import type { Email } from "./email.ts";
import type { MetaSignup } from "./messaging/signup.ts";
import type { MessagingProvider } from "./messaging/types.ts";

/** Everything the backend needs from outside. Tests pass their own versions. */
export interface Deps {
  db: Db;
  /** Returns null when the provider's API key has not been set. */
  ai(provider: string): AiProvider | null;
  messaging: Record<string, MessagingProvider>;
  /** Null until Meta has approved the app and its values are set. */
  signup: MetaSignup | null;
  /** Resolves a Supabase Auth access token to a user with a confirmed email. */
  verifyUser(token: string): Promise<{ id: string; email: string } | null>;
  /** Creates a sign-in and returns its first password, or null if the email already has one. */
  createLogin(email: string): Promise<string | null>;
  /** Null until an email service has been set up. */
  sendEmail: ((email: Email) => Promise<void>) | null;
  /** Lets work go on after the response has been sent. */
  background(work: Promise<unknown>): void;
  settings: Settings;
}

export interface Settings {
  /** Where the dashboard and demo pages are hosted, without a trailing slash. */
  dashboardOrigins: string[];
  /** The dashboard's full address, for links in emails. */
  dashboardUrl: string;
  /** Real WhatsApp numbers stay off until this is true. Test numbers always work. */
  whatsappProduction: boolean;
  /** Ceiling on AI spend across all businesses in a month. */
  platformLimitUsd: number;
  /** How long to wait for more messages before answering on WhatsApp. */
  debounceMs: number;
}

export async function logError(db: Db, businessId: string | null, source: string, error: unknown): Promise<void> {
  const message = (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 500);
  console.error(`[${source}] ${message}`);
  try {
    await db.system((tx) => tx`insert into studio.error_log (business_id, source, message) values (${businessId}, ${source}, ${message})`);
  } catch {
    // The console line above is the fallback when the database is the thing that failed.
  }
}
