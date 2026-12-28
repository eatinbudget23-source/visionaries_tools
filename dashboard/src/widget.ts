import { type ChatOptions, mountChat, theme } from "./chat.ts";

// Floating chat button:
//   <script src="https://…/widget.js" data-api="https://…/functions/v1/studio" data-token="…" async></script>
// Chat inside the page, at any number of places:
//   <div data-visionaries-chat data-api="…" data-token="…" style="height: 600px"></div>
//   <script src="https://…/widget.js" async></script>
// Optional on both: data-title, data-welcome, data-color="#0d5c5a", data-logo="https://…",
// data-suggestions="First question|Second question". On the button also: data-label, data-position="left".
const script = document.currentScript as HTMLScriptElement | null;

function read(data: DOMStringMap): ChatOptions | null {
  const { api, token, title, welcome, color, logo, suggestions } = data;
  if (!api || !token) return null;
  return { api, token, title, welcome, color, logo, suggestions: suggestions?.split("|").map((s) => s.trim()) };
}

function launch(options: ChatOptions, { position, label }: DOMStringMap): void {
  const side = position === "left" ? "left" : "right";
  const { back, text } = theme(options.color);
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host { all: initial; }
    .open { position: fixed; ${side}: 20px; bottom: 20px; z-index: 2147483000; background: ${back}; color: ${text}; border: 0; border-radius: 26px; padding: 14px 22px; font: 600 16px/1.2 system-ui, sans-serif; cursor: pointer; box-shadow: 0 6px 20px rgb(6 48 47 / .3); }
    .open:focus-visible { outline: 3px solid #f0a81c; outline-offset: 3px; }
    .panel { position: fixed; ${side}: 20px; bottom: 20px; z-index: 2147483000; width: 380px; height: min(620px, calc(100vh - 40px)); border-radius: 16px; overflow: hidden; box-shadow: 0 10px 40px rgb(6 48 47 / .35); }
    [hidden] { display: none; }
    @media (max-width: 480px) { .panel { inset: 0; width: auto; height: auto; border-radius: 0; } }
  </style><button class="open" type="button"></button><div class="panel" hidden></div>`;
  const button = root.querySelector<HTMLButtonElement>(".open")!;
  const panel = root.querySelector<HTMLElement>(".panel")!;
  button.textContent = label || "Chat with us";
  let started = false;
  button.onclick = () => {
    panel.hidden = false;
    button.hidden = true;
    // Nothing is loaded or stored until the visitor opens the chat.
    if (!started) mountChat(panel, { ...options, onClose: () => { panel.hidden = true; button.hidden = false; button.focus(); } });
    started = true;
    panel.shadowRoot?.querySelector("textarea")?.focus();
  };
  document.body.append(host);
}

function run(): void {
  for (const place of document.querySelectorAll<HTMLElement>("[data-visionaries-chat]:not([data-ready])")) {
    const options = read(place.dataset);
    if (!options) continue;
    place.dataset.ready = "";
    mountChat(place, options);
  }
  if (!script?.dataset.token) return;
  const options = read(script.dataset);
  if (options) launch(options, script.dataset);
  else console.error("Visionaries chat: data-api and data-token are required");
}

if (document.readyState === "loading") addEventListener("DOMContentLoaded", run);
else run();
