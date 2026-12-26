/** Every AI provider implements this, so a business can switch models without other changes. */
export interface AiProvider {
  generate(request: AiRequest): Promise<AiResult>;
}

export interface AiRequest {
  model: string;
  effort: "low" | "medium" | "high";
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  schema: Record<string, unknown>;
}

export interface AiUsage {
  /** Input tokens billed at the full rate. */
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
}

export interface AiResult {
  /** Parsed JSON, or null when the model refused or did not finish. */
  data: unknown;
  problem?: string;
  usage: AiUsage;
}

export const MAX_OUTPUT_TOKENS = 4000;
export const AI_TIMEOUT_MS = 45_000;

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
