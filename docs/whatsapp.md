# WhatsApp

## Test with Meta's test number

1. In the Meta app, open WhatsApp, API Setup. Note the test number's **Phone number ID** and add your own phone as a recipient.
2. In the dashboard, open the agent, **WhatsApp**, **Connect a number**. Leave "This is a test number" ticked.
3. Save the three credentials: access token, app secret (App settings, Basic) and a verify token that you make up. They are encrypted and never shown again.
4. Press **Check connection**. It asks Meta about the number and sends nothing.
5. Press **Turn on**. Copy the webhook address into the Meta app under WhatsApp, Configuration, with the same verify token. Subscribe to `messages`.
6. Send a message from your phone to the test number.

The token from API Setup expires after a short time. For longer tests, create a system user token in Meta Business Settings with `whatsapp_business_messaging` and `whatsapp_business_management`.

Never enter a number that is in use on the WhatsApp Business app.

## Real numbers are blocked

A number that is not marked as a test number cannot be turned on until the secret `WHATSAPP_PRODUCTION_ENABLED` is set to `true` in Supabase. Set it only after Meta's approvals.

## What is built

| Requirement | How |
|---|---|
| Genuine webhooks only | Meta's signature is checked on the raw body with the app secret |
| No duplicates | Each WhatsApp message ID can be stored once per business |
| Nothing lost | Messages and reply jobs are saved before Meta gets an answer. A job runs every minute to pick up what was left |
| Retries | Up to four attempts, only when it is certain that nothing was sent |
| Delivery status | Sent, delivered, read and failed are stored per message |
| 24-hour rule | Staff cannot send a normal reply after 24 hours. Message templates are not built yet |
| Opt-out | STOP or UNSUBSCRIBE pauses the AI and closes the chat |
| Separate accounts | Each number has its own credentials and belongs to one agent |

## Embedded Signup, later

Embedded Signup lets a client connect their own WhatsApp account from the dashboard. It depends on Meta: business verification, Tech Provider approval, and app review for advanced access to `whatsapp_business_messaging` and `whatsapp_business_management`.

Ready now: each number stores its WhatsApp account ID, app ID and how it was connected, credentials are kept per number, and one webhook address can serve all numbers of the same Meta app.

Still to build once approval is in sight: the signup button, the exchange of Meta's code for a client token, subscribing the app to the client's account, number registration, and message templates.
