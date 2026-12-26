export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? "http://localhost:8787";
/** The publishable key. It is meant to be public and gives no access to studio data. */
export const SUPABASE_KEY: string = import.meta.env.VITE_SUPABASE_KEY ?? "";
export const API = SUPABASE_KEY ? `${SUPABASE_URL}/functions/v1/studio` : `${SUPABASE_URL}/studio`;
