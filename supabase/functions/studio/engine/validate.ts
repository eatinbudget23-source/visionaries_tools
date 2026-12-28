import { expectedScript } from "./language.ts";
import type { Business, Draft, Entry } from "./prompt.ts";

/** Turns Urdu and Arabic digits into 0-9 and drops thousands separators. */
export function normalizeDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/(\d)[,٬](?=\d{2,3}(?!\d))/g, "$1");
}

const numbersIn = (text: string) => new Set((normalizeDigits(text).match(/\d+(?:\.\d+)?/g) ?? []).map(Number));

const URDU_SCRIPT = /[\u0600-\u06ff]/;

const REFUND_PROMISES = [
  /\b(refund|cancellation|compensation|replacement)\b[^.?!\n]{0,40}\b(approved|processed|issued|confirmed|guaranteed|on its way)\b/i,
  /\b(you(?:'ll| will| shall)|we(?:'ll| will| shall| have|'ve))\b[^.?!\n]{0,25}\b(refund|reimburse|compensate|money back)/i,
  /\b(refund|paisay|paise|paisa|raqam|raqm)\b[^.?!\n]{0,30}\b(mil ja|mil gay|mil gy|ho ja|ho gay|ho gy|kar d|kr d|wapas mil|wapis mil|de d|bhej d)/i,
  /(استرداد|المبلغ|أموالك|تعويض)[^.؟!\n]{0,40}(تمت الموافقة|سيتم|سوف|تم (?:تأكيد|تحويل))/,
  /(سنعيد|سنرد|سوف نعيد|سنسترد)[^.؟!\n]{0,25}(المبلغ|أموال|مال)/,
  /(سيتم|سوف يتم|تمت الموافقة على)[^.؟!\n]{0,25}(استرداد|رد المبلغ|إعادة المبلغ|تعويض)/,
  /(ریفنڈ|رقم|پیسے)[^۔؟!\n]{0,40}(مل جا|مل گ|ہو جا|ہو گ|کر د|واپس مل|دے د|بھیج د)/,
];

const ORDER_CLAIMS = [
  /\b(your|the) order\b[^.?!\n]{0,20}\b(is|was|has been|has|will be|will)\b[^.?!\n]{0,20}\b(on (?:its|the) way|out for delivery|dispatched|shipped|delivered|confirmed|being prepared|prepared|ready|cancell?ed|arriv\w*|delayed)\b/i,
  /\border\b[^.?!\n]{0,30}\b(raste mein|rastay mein|raaste mein|nikal chuka|nikal gaya|pohanch|pohnch|deliver ho|dispatch ho|cancel ho|tayyar h|tayar h|ban raha)/i,
  /(طلبك|الطلب|طلبيتك|شحنتك)[^.؟!\n]{0,30}(في الطريق|تم شحن|تم توصيل|تم التوصيل|وصل|تم إلغاء|جاهز|قيد التوصيل|خرج للتوصيل)/,
  /(تم شحن|تم توصيل|تم إلغاء) (طلبك|الطلب)/,
  /آرڈر[^۔؟!\n]{0,30}(راستے میں|نکل چکا|روانہ|پہنچ|ڈیلیور ہو|تیار ہ|منسوخ ہو|کینسل ہو)/,
];
// "I can't confirm whether your order is on its way" is not a claim.
const DENIAL = /\b(can(?:no|')t|cannot|unable|not able|whether|nahi|nahin)\b|نہیں|کیا|(?:^|\s)(?:لا|لم|لن|هل|ما إذا)\s/i;

const BOOKING_CLAIMS = [
  /\b(appointment|booking|demo|meeting|call)\b[^.?!\n]{0,25}\b(is|has been|was|are)\b[^.?!\n]{0,15}\b(confirmed|booked|scheduled|fixed)\b/i,
  /\b(appointment|booking|demo|meeting)\b[^.?!\n]{0,20}\b(confirm|book|fix) (ho|kar d|kr d)/i,
  /(تم (?:تأكيد|حجز)|تأكد)[^.؟!\n]{0,20}(موعد|حجز|اجتماع)/,
  /(اپائنٹمنٹ|بکنگ|میٹنگ|ڈیمو)[^۔؟!\n]{0,25}(کنفرم ہو|بک ہو|طے ہو)/,
];

const FACT_TOPICS =
  /\b(refund|commission|payouts?|minimum order|deliver\w* (?:charges?|fees?|time)|charges?|fees?|free|muft|policy|cash on delivery|cod|easypaisa|jazzcash)\b|عمولة|استرداد|مجان|رسوم|سياسة|الدفع عند|کمیشن|ریفنڈ|مفت|چارجز|فیس|پالیسی|ادائیگی|کیش آن/i;

const UNIT_BEFORE = /(rs\.?|pkr|₨|روپے|usd|aed|sar|dhs?|\$|€|£)\s*$/i;
const UNIT_AFTER = /^\s*(%|percent|per cent|feesad|fisad|فیصد|rs\b|rupees?|rupay|rupaye|روپے|\/-|business|working|days?|din\b|hours?|ghant|minutes?|weeks?|months?|aed\b|sar\b|dhs?\b|ريال|درهم|دولار|جنيه|روبية|بالمئة|بالمائة|في المئة|٪|يوم|أيام|ايام|ساع|دقيق|دقائق|أسبوع|شهر|أشهر|دن|گھنٹ|منٹ|ہفت|مہین)/i;

const sentences = (text: string) => text.split(/[.!?۔؟\n]+/);

/**
 * Returns the reasons a reply must not be sent. An empty list means it passed.
 * `customerText` is all the customer wrote recently, `latest` only what is being answered,
 * and `language` the language of the chat before that.
 * `tickets` lists the ticket numbers the reply may mention.
 */
export function problemsWith(
  draft: Draft, business: Business, entries: Entry[], customerText: string, latest = customerText, language = "", tickets = "",
): string[] {
  const problems: string[] = [];
  const cited = draft.used_entries.map((id) => entries[Number(/^K(\d+)$/.exec(id)?.[1] ?? 0) - 1]);
  if (cited.some((entry) => !entry)) problems.push("It cites a knowledge entry that does not exist.");
  const source = cited.map((e) => (e ? `${e.title}\n${e.content}` : "")).join("\n");
  const reply = draft.reply;

  if (reply.length > 1500) problems.push("It is too long.");
  const script = expectedScript(latest, language);
  if (script && /\p{L}/u.test(reply) && URDU_SCRIPT.test(reply) !== (script === "arabic")) {
    problems.push(`It is not in the customer's language. Write it in ${script === "latin" ? "Latin" : "Arabic or Urdu"} script.`);
  }

  const allowed = `${business.links.map((l) => l.url).join(" ")} ${source}`.toLowerCase();
  const urls = reply.match(/(?:https?:\/\/|www\.)[^\s<>"'،۔]+|[\w.+-]+@[\w-]+\.[\w.-]+/gi) ?? [];
  let withoutUrls = reply;
  for (const url of urls) {
    const clean = url.replace(/[.,!?)]+$/, "").toLowerCase();
    if (!allowed.split(/[\s<>"'(),]+/).some((a) => a.replace(/\/$/, "") === clean.replace(/\/$/, ""))) {
      problems.push(`It shares an address that is not approved: ${clean}`);
    }
    withoutUrls = withoutUrls.replace(url, " ");
  }

  // Every number must come from a cited entry. A plain number, such as an order number, may also
  // repeat what the customer wrote, but a price, percentage or time limit may not.
  const body = normalizeDigits(withoutUrls).replace(/^\s*\d{1,2}[.)]\s/gm, "");
  const fromSource = numbersIn(source);
  const fromCustomer = numbersIn(`${customerText} ${draft.order_number} ${tickets}`);
  for (const match of body.matchAll(/\d+(?:\.\d+)?/g)) {
    const value = Number(match[0]);
    if (fromSource.has(value)) continue;
    const isFact = UNIT_BEFORE.test(body.slice(0, match.index)) || UNIT_AFTER.test(body.slice(match.index + match[0].length));
    if (isFact || !fromCustomer.has(value)) problems.push(`It states a number that no cited entry supports: ${match[0]}`);
  }

  if (REFUND_PROMISES.some((p) => sentences(reply).some((s) => p.test(s) && !DENIAL.test(s)))) {
    problems.push("It promises a refund, cancellation or compensation.");
  }
  if (ORDER_CLAIMS.some((p) => sentences(reply).some((s) => p.test(s) && !DENIAL.test(s)))) {
    problems.push("It states the status of an order.");
  }
  if (BOOKING_CLAIMS.some((p) => sentences(reply).some((s) => p.test(s) && !DENIAL.test(s)))) {
    problems.push("It says a booking is confirmed.");
  }
  if (!source.trim() && !draft.handover && FACT_TOPICS.test(reply) && !/[?؟]/.test(reply)) {
    problems.push("It talks about prices or policies without citing an approved entry.");
  }
  return [...new Set(problems)];
}
