export interface Email {
  to: string[];
  subject: string;
  text: string;
}

/** Sends email through Resend. */
export const resendEmail = (key: string, from: string, fetcher: typeof fetch = fetch) => async (email: Email): Promise<void> => {
  const res = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ from, ...email }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return;
  const reply = await res.json().catch(() => ({}));
  throw new Error(`The alert email was refused: HTTP ${res.status} ${String(reply.message ?? "").slice(0, 200)}`);
};
