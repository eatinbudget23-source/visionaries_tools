const REGION: string = import.meta.env.VITE_FUNCTION_REGION ?? "";

/**
 * Runs the backend next to its database. By default Supabase runs it near the visitor, and then
 * every database query crosses the world. One message needs many queries.
 */
export const nearDatabase = (url: string): string =>
  REGION ? `${url}${url.includes("?") ? "&" : "?"}forceFunctionRegion=${REGION}` : url;
