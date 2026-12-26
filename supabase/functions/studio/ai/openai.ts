import OpenAI from "openai";
import { AI_TIMEOUT_MS, type AiProvider, MAX_OUTPUT_TOKENS, parseJson } from "./types.ts";

export function openaiProvider(apiKey: string): AiProvider {
  const client = new OpenAI({ apiKey, timeout: AI_TIMEOUT_MS, maxRetries: 1 });
  return {
    async generate({ model, effort, system, messages, schema }) {
      const response = await client.responses.create({
        model,
        instructions: system,
        input: messages,
        max_output_tokens: MAX_OUTPUT_TOKENS,
        reasoning: { effort },
        store: false,
        text: { format: { type: "json_schema", name: "assistant_reply", strict: true, schema } },
      });
      const cached = response.usage?.input_tokens_details?.cached_tokens ?? 0;
      const usage = {
        input: (response.usage?.input_tokens ?? 0) - cached,
        cachedInput: cached,
        cacheWrite: 0,
        output: response.usage?.output_tokens ?? 0,
      };
      if (response.status !== "completed") return { data: null, problem: `stopped: ${response.status}`, usage };
      // A refusal leaves output_text empty, so it ends up here as unusable output.
      const data = parseJson(response.output_text);
      return data === null ? { data, problem: "refused or not valid JSON", usage } : { data, usage };
    },
  };
}
