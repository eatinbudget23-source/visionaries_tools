import Anthropic from "@anthropic-ai/sdk";
import { AI_TIMEOUT_MS, type AiProvider, MAX_OUTPUT_TOKENS, parseJson } from "./types.ts";

export function anthropicProvider(apiKey: string): AiProvider {
  const client = new Anthropic({ apiKey, timeout: AI_TIMEOUT_MS, maxRetries: 1 });
  return {
    async generate({ model, effort, system, messages, schema }) {
      const response = await client.messages.create({
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        // The system prompt is the same for every message to a business, so it is cached.
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages,
        output_config: { effort, format: { type: "json_schema", schema } },
      });
      const usage = {
        input: response.usage.input_tokens,
        cachedInput: response.usage.cache_read_input_tokens ?? 0,
        cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
        output: response.usage.output_tokens,
      };
      if (response.stop_reason !== "end_turn") return { data: null, problem: `stopped: ${response.stop_reason}`, usage };
      const text = response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
      const data = parseJson(text);
      return data === null ? { data, problem: "reply was not valid JSON", usage } : { data, usage };
    },
  };
}
