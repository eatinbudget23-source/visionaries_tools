import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import { mountChat } from "./chat.ts";
import { API } from "./config.ts";

document.addEventListener("visionaries-chat-ready", (event) => {
  document.title = `${(event as CustomEvent<string>).detail} chat demo`;
});
// The token is after the #, so browsers do not send it to the page host.
mountChat(document.getElementById("chat")!, { api: API, token: location.hash.slice(1) || "missing" });
