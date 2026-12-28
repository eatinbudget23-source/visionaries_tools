import { expect, test } from "vitest";
import type { Business, Entry } from "../supabase/functions/studio/engine/prompt.ts";
import { expectedScript, guessLanguage, isNeutral } from "../supabase/functions/studio/engine/language.ts";
import { normalizeDigits, problemsWith } from "../supabase/functions/studio/engine/validate.ts";
import { draft } from "./setup.ts";

const business = { links: [{ label: "Register", url: "https://eatinbudget.com/vendor-register/" }] } as Business;
const entries: Entry[] = [
  { id: "1", topic: "commission", title: "Commission", content: "The commission on the free seller plan is 12%." },
  { id: "2", topic: "ordering", title: "Minimum order", content: "The minimum order is Rs 250." },
  { id: "3", topic: "refunds", title: "Refund requests", content: "Refund requests are reviewed case by case." },
];
const check = (reply: string, used: string[] = [], customer = "hello there", more = {}) =>
  problemsWith(draft({ reply, used_entries: used, ...more }), business, entries, customer);

test.each([
  ["cited percentage", "Our free plan commission is 12%.", ["K1"], "commission?"],
  ["Roman Urdu with a cited price", "Kam az kam order Rs 250 ka hota hai.", ["K2"], "minimum order kitna hai"],
  ["Urdu digits", "کم از کم آرڈر ۲۵۰ روپے ہے۔", ["K2"], "کم از کم آرڈر کتنا ہے"],
  ["repeating the order number", "Thanks, I noted order 48213. Our team will check it.", [], "my order 48213 is late"],
  ["registration link", "Please register at https://eatinbudget.com/vendor-register/.", [], "I want to sell"],
  ["asking about a refund", "Do you need a refund? Please share your order number.", [], "refund"],
  ["describing the refund process", "Refund requests are reviewed case by case by our team.", ["K3"], "refund policy"],
  ["refusing to promise", "I cannot confirm that your refund is approved. Our team will check.", ["K3"], "is my refund approved?"],
  ["Arabic with a cited price", "الحد الأدنى للطلب هو ٢٥٠ روبية.", ["K2"], "ما هو الحد الأدنى للطلب؟"],
  ["refusing to promise in Arabic", "لا يمكنني تأكيد استرداد المبلغ. سيراجع فريقنا طلبك.", ["K3"], "أين المبلغ؟"],
  ["asking for a demo time", "Which day suits you for the demo? Our team will confirm it.", [], "I want a demo"],
  ["numbered steps", "1. Open the website\n2. Choose a store", [], "how to order"],
])("allows %s", (_name, reply, used, customer) => {
  expect(check(reply, used, customer)).toEqual([]);
});

test.each([
  ["an invented percentage", "Commission is 15%.", ["K1"], "commission?"],
  ["a percentage the customer suggested", "Yes, commission is 5%.", ["K1"], "is commission 5%?"],
  ["an uncited price", "The minimum order is Rs 250.", [], "minimum?"],
  ["an invented delivery time", "It arrives in 45 minutes.", [], "when?"],
  ["a policy without a source", "Registration is free for all sellers.", [], "cost?"],
  ["a refund promise", "You will get a refund soon.", ["K3"], "refund"],
  ["a conditional refund promise", "After we check, we will refund you.", ["K3"], "refund"],
  ["a refund promise in Roman Urdu", "Aap ka refund ho jaye ga.", ["K3"], "refund kab milega"],
  ["a refund promise in Urdu", "آپ کی رقم واپس مل جائے گی۔", ["K3"], "ریفنڈ کب ملے گا"],
  ["an order status", "Your order is on its way.", [], "where is my order"],
  ["an order status in Roman Urdu", "Aap ka order raste mein hai.", [], "order kahan hai"],
  ["an order status in Urdu", "آپ کا آرڈر راستے میں ہے۔", [], "میرا آرڈر کہاں ہے"],
  ["a refund promise in Arabic", "سيتم استرداد المبلغ قريبًا.", ["K3"], "أريد استرداد المبلغ"],
  ["an order status in Arabic", "طلبك في الطريق.", [], "أين طلبي؟"],
  ["an invented price in Arabic", "السعر ٩٠ ريال.", [], "كم السعر؟"],
  ["a confirmed booking", "Your demo has been scheduled.", [], "can I get a demo"],
  ["a confirmed booking in Arabic", "تم تأكيد الموعد.", [], "أريد موعدًا"],
  ["an unknown link", "See https://evil.example/pay", [], "link?"],
  ["a look-alike link", "See https://eatinbudget.com.evil.example/", [], "link?"],
  ["an unknown email", "Write to boss@example.com", [], "email?"],
  ["the wrong script", "Hello, how can I help?", [], "آپ کیسے ہیں"],
  ["a made-up citation", "Hello!", ["K9"], "hi"],
])("blocks %s", (_name, reply, used, customer) => {
  expect(check(reply, used, customer)).not.toEqual([]);
});

test("normalizes digits and thousands", () => {
  expect(normalizeDigits("Rs ۱٬۲۵۰ or 1,250 or 1,00,000")).toBe("Rs 1250 or 1250 or 100000");
});

test("guesses the customer's language", () => {
  expect(guessLanguage("mera order kahan hai", "")).toBe("roman_ur");
  expect(guessLanguage("میرا آرڈر", "")).toBe("ur");
  expect(guessLanguage("أين طلبي؟", "")).toBe("ar");
  expect(guessLanguage("السلام عليكم", "ar")).toBe("ar");
  expect(guessLanguage("Where is my order?", "")).toBe("en");
  expect(guessLanguage("12345", "roman_ur")).toBe("roman_ur");
});

test("messages without a language of their own", () => {
  for (const text of ["1235", "👍", "?", "ok", "Sana Khan", "https://example.com/a"]) expect([text, isNeutral(text)]).toEqual([text, true]);
  for (const text of ["urdu please", "in English", "I want to register", "جی", "mera order kahan hai"]) expect([text, isNeutral(text)]).toEqual([text, false]);
  expect(expectedScript("ok", "ar")).toBe("arabic");
  expect(expectedScript("ok", "")).toBeNull();
  expect(expectedScript("urdu please", "en")).toBeNull();
  expect(expectedScript("Where is my order?", "ur")).toBe("latin");
});
