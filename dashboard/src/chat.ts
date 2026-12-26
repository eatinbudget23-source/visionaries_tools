import { nearDatabase } from "./region.ts";

/** The customer-facing chat. The demo page and the website widget both use it. It has no dependencies. */
export interface ChatOptions {
  api: string;
  token: string;
  onClose?: () => void;
  /** Everything below is optional and changes only how the chat looks on one website. */
  title?: string;
  welcome?: string;
  color?: string;
  logo?: string;
  suggestions?: string[];
}

/** Urdu has letters that Arabic does not. */
export const scriptOf = (text: string) => (/[ٹڈڑںےہھگچپکی]/.test(text) ? "ur" : /[\u0600-\u06ff]/.test(text) ? "ar" : "");

/** Accepts only a plain hex colour, and picks white or dark text that stays readable on it. */
export function theme(color: string | undefined): { back: string; text: string } {
  const back = /^#[0-9a-f]{6}$/i.test(color ?? "") ? color! : "#0d5c5a";
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(back.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return { back, text: 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#14282b" : "#ffffff" };
}

interface Message {
  seq: number;
  author: "customer" | "assistant" | "staff";
  body: string;
}

const POLL_MS = 5000;

const CSS = `
:host { all: initial; display: block; height: 100%; }
* { box-sizing: border-box; }
.chat { height: 100%; display: flex; flex-direction: column; background: #fbfcfc; color: #14282b; font: 15px/1.5 system-ui, "Segoe UI", Roboto, sans-serif; border-radius: inherit; overflow: hidden; }
header { background: var(--brand); color: var(--on-brand); padding: 14px 16px; display: flex; align-items: center; gap: 12px; }
header div { flex: 1; min-width: 0; }
h1 { font-size: 16px; line-height: 1.3; font-weight: 650; margin: 0; }
header p { margin: 0; font-size: 13px; opacity: .85; }
header img { width: 36px; height: 36px; border-radius: 8px; object-fit: contain; background: #fff; }
.ideas { display: flex; flex-wrap: wrap; gap: 8px; }
.ideas button { background: #fff; color: #14282b; border: 1px solid #9db0af; border-radius: 16px; padding: 6px 13px; text-align: start; }
.ideas button:hover { border-color: var(--brand); }
button { font: inherit; cursor: pointer; border: 0; }
button:focus-visible, textarea:focus-visible { outline: 3px solid #f0a81c; outline-offset: 2px; }
.close { background: none; color: inherit; width: 36px; height: 36px; font-size: 22px; line-height: 1; border-radius: 8px; }
.log { flex: 1; overflow-y: auto; padding: 18px 14px; display: flex; flex-direction: column; gap: 10px; }
.m { max-width: 82%; padding: 9px 13px; border-radius: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.m:lang(ur) { font-family: "Noto Nastaliq Urdu", "Jameel Noori Nastaleeq", serif; line-height: 2.2; }
.assistant, .staff { align-self: flex-start; background: #e6eeed; border-bottom-left-radius: 4px; }
.staff { background: #fdf0d2; }
.customer { align-self: flex-end; background: var(--brand); color: var(--on-brand); border-bottom-right-radius: 4px; }
.m a { color: #0b4f7a; }
.note { align-self: center; text-align: center; font-size: 13px; color: #4b6163; max-width: 34ch; }
form { display: flex; gap: 8px; padding: 12px; border-top: 1px solid #d5dfde; background: #fff; }
textarea { flex: 1; font: inherit; color: inherit; background: #fff; resize: none; height: 44px; max-height: 120px; padding: 10px 12px; border: 1px solid #9db0af; border-radius: 10px; }
.send { background: var(--brand); color: var(--on-brand); padding: 0 16px; border-radius: 10px; font-weight: 600; }
.send:disabled { opacity: .55; cursor: default; }`;

export function mountChat(host: HTMLElement, options: ChatOptions): { destroy(): void } {
  const { api, token, onClose } = options;
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Node[]): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...children);
    return node;
  };
  const title = el("h1", { textContent: "Chat" });
  const subtitle = el("p", { textContent: "Connecting" });
  const log = el("div", { className: "log" });
  log.setAttribute("role", "log");
  const input = el("textarea", { maxLength: 1000, placeholder: "Write a message", rows: 1, dir: "auto" });
  input.setAttribute("aria-label", "Message");
  const sendButton = el("button", { className: "send", type: "submit", textContent: "Send", disabled: true });
  const form = el("form", {}, input, sendButton);
  const header = el("header");
  if (options.logo?.startsWith("https://")) header.append(el("img", { src: options.logo, alt: "" }));
  header.append(el("div", {}, title, subtitle));
  if (onClose) {
    const close = el("button", { className: "close", type: "button", textContent: "×", onclick: onClose });
    close.setAttribute("aria-label", "Close chat");
    header.append(close);
  }
  const { back, text: onBrand } = theme(options.color);
  root.replaceChildren(el("style", { textContent: `${CSS}\n.chat { --brand: ${back}; --on-brand: ${onBrand}; }` }), el("div", { className: "chat" }, header, log, form));

  const key = `visionaries-chat:${token}`;
  let session = read(key);
  let lastSeq = 0;
  let busy = false;
  let timer = 0;
  let note: HTMLElement | null = null;
  const pending = new Set<HTMLElement>();
  let ideas: HTMLElement | null = null;

  async function request(method: string, path: string, body?: object) {
    const res = await fetch(nearDatabase(`${api}/chat${path}`), {
      method,
      headers: { "content-type": "application/json", ...(session ? { authorization: `Bearer ${session.session}` } : {}) },
      body: body && JSON.stringify(body),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) throw Object.assign(new Error(data?.error ?? "No connection. Please try again."), { status: res?.status ?? 0 });
    return data;
  }

  async function start(): Promise<void> {
    session = null;
    session = await request("POST", "/session", { token });
    write(key, session);
    lastSeq = 0;
  }

  function add(author: Message["author"], body: string): HTMLElement {
    const node = el("div", { className: `m ${author}`, dir: "auto" });
    node.lang = scriptOf(body);
    if (author === "customer") node.textContent = body;
    else {
      for (const part of body.split(/(https:\/\/[^\s<>"'،۔]*[^\s<>"'،۔.,!?)])/)) {
        node.append(part.startsWith("https://") ? el("a", { href: part, target: "_blank", rel: "noopener", textContent: part }) : part);
      }
    }
    log.insertBefore(node, note);
    log.scrollTop = log.scrollHeight;
    return node;
  }

  function say(text: string): void {
    note?.remove();
    note = text ? el("div", { className: "note", textContent: text }) : null;
    if (note) log.append(note);
    log.scrollTop = log.scrollHeight;
  }

  function show(data: { messages: Message[]; with_team: boolean }): void {
    for (const m of data.messages) {
      if (m.seq <= lastSeq) continue;
      lastSeq = m.seq;
      if (m.author === "customer") {
        const local = [...pending].find((node) => node.textContent === m.body);
        if (local) {
          pending.delete(local);
          continue;
        }
      }
      add(m.author, m.body);
    }
    subtitle.textContent = data.with_team ? "A team member will reply here" : "AI assistant";
  }

  async function poll(): Promise<void> {
    if (session && !busy && !document.hidden) {
      try {
        show(await request("GET", `/messages?after=${lastSeq}`));
      } catch (error) {
        if ((error as { status: number }).status === 401) return end();
      }
    }
    timer = window.setTimeout(poll, POLL_MS);
  }

  function end(): void {
    session = null;
    write(key, null);
    say("This chat has ended. Reload the page to start a new one.");
    input.disabled = sendButton.disabled = true;
  }

  async function submit(): Promise<void> {
    const text = input.value.trim();
    // Until the chat has connected, the text stays in the box.
    if (!text || busy || !session) return;
    ideas?.remove();
    busy = sendButton.disabled = true;
    input.value = "";
    const bubble = add("customer", text);
    pending.add(bubble);
    say("Writing a reply");
    try {
      const data = await request("POST", `/messages?after=${lastSeq}`, { text });
      say("");
      show(data);
    } catch (error) {
      pending.delete(bubble);
      bubble.remove();
      input.value ||= text;
      say((error as Error).message);
      if ((error as { status: number }).status === 401) end();
    }
    busy = false;
    sendButton.disabled = input.disabled;
    input.focus();
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    void submit();
  };
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  void (async () => {
    try {
      let earlier = null;
      if (session) earlier = await request("GET", "/messages").catch(() => null);
      if (!earlier) await start();
      title.textContent = options.title || session!.name;
      document.dispatchEvent(new CustomEvent("visionaries-chat-ready", { detail: session!.name }));
      subtitle.textContent = "AI assistant";
      add("assistant", options.welcome || session!.greeting);
      if (earlier) show(earlier);
      const questions = (options.suggestions ?? []).filter(Boolean).slice(0, 6);
      if (questions.length && !earlier?.messages.length) {
        ideas = el("div", { className: "ideas" }, ...questions.map((q) => el("button", {
          type: "button", textContent: q, dir: "auto", onclick: () => { input.value = q; void submit(); },
        })));
        log.append(ideas);
      }
      sendButton.disabled = false;
      timer = window.setTimeout(poll, POLL_MS);
    } catch (error) {
      subtitle.textContent = "Not available";
      input.disabled = true;
      say((error as Error).message);
    }
  })();

  return { destroy: () => clearTimeout(timer) };
}

type Session = { session: string; name: string; greeting: string } | null;

// Some browsers block storage inside other sites. The chat then simply does not survive a reload.
function read(key: string): Session {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function write(key: string, value: Session): void {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch { /* storage is blocked */ }
}
