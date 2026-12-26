import postgres from "postgres";

export type Tx = postgres.TransactionSql;

export interface Db {
  /** Work for one business. Row level security hides every other business. */
  tenant<T>(businessId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Cross-business work: routing, the job queue and staff administration. */
  system<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function connect(url: string, max = 3): Db {
  // `prepare: false` keeps this working through Supabase's transaction pooler.
  const sql = postgres(url, { max, prepare: false, idle_timeout: 20, onnotice: () => {} });
  return {
    tenant: (businessId, fn) =>
      sql.begin(async (tx) => {
        await tx`select set_config('app.business_id', ${businessId}, true)`;
        await tx`set local role studio_app`;
        return await fn(tx);
      }) as Promise<never>,
    system: (fn) => sql.begin(fn) as Promise<never>,
    close: () => sql.end({ timeout: 5 }),
  };
}

export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "23505";
}
