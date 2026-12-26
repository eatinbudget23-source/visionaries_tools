import { mountChat } from "./chat.ts";

// Usage: <script src="https://…/widget.js" data-api="https://…/functions/v1/studio" data-token="…" async></script>
const script = document.currentScript as HTMLScriptElement | null;
const { api, token } = script?.dataset ?? {};

function launch(): void {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host { all: initial; }
    .open { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; background: #0d5c5a; color: #fff; border: 0; border-radius: 26px; padding: 14px 22px; font: 600 16px/1.2 system-ui, sans-serif; cursor: pointer; box-shadow: 0 6px 20px rgb(6 48 47 / .3); }
    .open:focus-visible { outline: 3px solid #f0a81c; outline-offset: 3px; }
    .panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 380px; height: min(620px, calc(100vh - 40px)); border-radius: 16px; overflow: hidden; box-shadow: 0 10px 40px rgb(6 48 47 / .35); }
    [hidden] { display: none; }
    @media (max-width: 480px) { .panel { inset: 0; width: auto; height: auto; border-radius: 0; } }
  </style><button class="open" type="button">Chat with us</button><div class="panel" hidden></div>`;
  const button = root.querySelector<HTMLButtonElement>(".open")!;
  const panel = root.querySelector<HTMLElement>(".panel")!;
  let started = false;
  button.onclick = () => {
    panel.hidden = false;
    button.hidden = true;
    // Nothing is loaded or stored until the visitor opens the chat.
    if (!started) mountChat(panel, { api: api!, token: token!, onClose: () => { panel.hidden = true; button.hidden = false; button.focus(); } });
    started = true;
    panel.shadowRoot?.querySelector("textarea")?.focus();
  };
  document.body.append(host);
}

if (!api || !token) console.error("Visionaries chat: data-api and data-token are required");
else if (document.body) launch();
else addEventListener("DOMContentLoaded", launch);
