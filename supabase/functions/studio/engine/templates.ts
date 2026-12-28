/** Starting points for a new AI employee. Everything can be changed later under Agent settings. */
interface Template {
  label: string;
  tone: string;
  intents: { key: string; description: string }[];
  lead_fields: { key: string; label: string; required: boolean }[];
}

const general = { key: "general", description: "Any question about the business" };
const support = { key: "support", description: "An existing customer who needs help" };
const sales = { key: "sales", description: "Someone interested in a product or service" };
const appointment = { key: "appointment", description: "Someone who wants a booking or a call" };
const name = { key: "name", label: "Full name", required: true };
const phone = { key: "phone", label: "Phone number", required: true };

export const TEMPLATES = {
  support: {
    label: "Customer support",
    tone: "Friendly, patient and clear.",
    intents: [general, support, { key: "order", description: "A question about an order or a delivery" }, { key: "complaint", description: "Someone who is unhappy" }],
    lead_fields: [name, phone],
  },
  sales: {
    label: "Sales and leads",
    tone: "Warm, confident and helpful, never pushy.",
    intents: [general, sales, { key: "pricing", description: "Someone asking what something costs" }, support],
    lead_fields: [name, phone, { key: "need", label: "What they need", required: true }, { key: "budget", label: "Budget", required: false }],
  },
  reception: {
    label: "Receptionist and bookings",
    tone: "Polite, professional and brief.",
    intents: [general, appointment, { key: "change_booking", description: "Someone who wants to move or cancel a booking" }, support],
    lead_fields: [name, phone, { key: "preferred_time", label: "Preferred day and time", required: true }, { key: "service", label: "Service wanted", required: false }],
  },
} satisfies Record<string, Template>;

/** Questions that almost every customer asks. An answer becomes a knowledge entry that waits for approval. */
export const STARTER_FACTS = {
  hours: { topic: "hours", title: "Opening hours" },
  services: { topic: "services", title: "Products and services" },
  pricing: { topic: "pricing", title: "Prices" },
  delivery: { topic: "delivery", title: "Delivery and service area" },
  payment: { topic: "payment", title: "Ways to pay" },
  refunds: { topic: "refunds", title: "Refunds and cancellations" },
  contact: { topic: "support", title: "Contact details and location" },
} as const;
