# Website chat

First create a chat in the dashboard: open the agent, **Demo and website chat**, **Add to a website**, and enter the website's address. Include both the `www` and the plain version if both are used. The connection key works only on those addresses.

## WordPress

Upload `visionaries-ai-assistant.zip` under Plugins, Add New, Upload Plugin. Paste the connection key under Settings, Visionaries AI.

- `[visionaries_chat height="600"]` puts the chat inside a page. In Elementor, use the Visionaries AI Chat widget.
- If a cache or optimisation plugin combines scripts, exclude `widget.js`. It has to know its own script tag.

## Any other website

Paste this before `</body>`. The dashboard shows it with your own values.

```html
<script src="https://studio.example.com/widget.js" data-api="…" data-token="…" async></script>
```

| Optional setting | Example |
|---|---|
| `data-title` | `Shop help` |
| `data-welcome` | `Welcome! What are you looking for?` |
| `data-color` | `#0d5c5a`. The text turns dark or white to stay readable. |
| `data-logo` | `https://example.com/logo.png` |
| `data-suggestions` | `How do I order?|Where do you deliver?` |
| `data-label` | `Ask us`, the text on the button |
| `data-position` | `left` |

To put the chat inside the page instead of behind a button:

```html
<div data-visionaries-chat data-api="…" data-token="…" style="height: 600px"></div>
<script src="https://studio.example.com/widget.js" async></script>
```
