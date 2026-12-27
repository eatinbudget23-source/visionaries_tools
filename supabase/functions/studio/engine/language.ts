import type { Draft } from "./prompt.ts";

export type Language = "en" | "ar" | "ur" | "roman_ur";
const LANGUAGES: readonly string[] = ["en", "ar", "ur", "roman_ur"];

const ROMAN_URDU = /\b(hai|hain|kya|kia|kaise|kese|mujhe|mera|meri|mere|nahi|nahin|aap|ap|kab|kahan|karna|krna|chahiye|chahye|shukriya|salam|bhai|ka|ki|ko|se|mein|ho|hoon)\b/gi;
const NAMES_A_LANGUAGE = /english|angrezi|urdu|arabic|arabi|انگریزی|انگلش|اردو|عربی|العربية|عربي|الإنجليزية|الانجليزية|انجليزي/i;

/**
 * Whether a message says nothing about the customer's language: a number, an emoji, a name, "ok".
 * The chat then stays in the language it had.
 */
export function isNeutral(text: string): boolean {
  if (NAMES_A_LANGUAGE.test(text)) return false;
  const words = text.replace(/https?:\S+|\S+@\S+/g, " ").match(/\p{L}[\p{L}\p{M}'’]*/gu) ?? [];
  if (words.length === 0) return true;
  return words.length <= 2 && !/[\u0600-\u06ff]/.test(text);
}

const known = (language: string) => (LANGUAGES.includes(language) ? (language as Language) : null);

/** The language of the customer's words, for texts that the AI did not write. */
export function guessLanguage(text: string, previous: string): Language {
  if (isNeutral(text) && known(previous)) return previous as Language;
  // Urdu has letters that Arabic does not, and the other way round.
  if (/[ٹڈڑںےہھگچپکی]/.test(text)) return "ur";
  if (/[ةيكىأإ]/.test(text)) return "ar";
  if (/[\u0600-\u06ff]/.test(text)) return previous === "ar" ? "ar" : "ur";
  if ((text.match(ROMAN_URDU) ?? []).length >= 2) return "roman_ur";
  if (previous === "roman_ur" && text.length < 25) return "roman_ur";
  return "en";
}

/** The language of the chat after this reply. One "ok" does not turn an Arabic chat into an English one. */
export function languageAfter(draft: Draft, latest: string, previous: string): string {
  return isNeutral(latest) && known(previous) ? previous : draft.language;
}

/** The script a reply must use, or null when either is fine. */
export function expectedScript(latest: string, previous: string): "arabic" | "latin" | null {
  if (NAMES_A_LANGUAGE.test(latest)) return null; // "Urdu please" may be answered in Urdu.
  if (isNeutral(latest)) return known(previous) ? (previous === "ar" || previous === "ur" ? "arabic" : "latin") : null;
  return /[\u0600-\u06ff]/.test(latest) ? "arabic" : "latin";
}
