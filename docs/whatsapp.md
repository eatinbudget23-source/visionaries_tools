# WhatsApp

## Test with Meta's test number

1. In the Meta app, open WhatsApp, API Setup. Note the test number's **Phone number ID** and the **WhatsApp Business Account ID**, and add your own phone as a recipient.
2. In the dashboard, open the agent, **WhatsApp**, **Connect a number**. Leave "This is a test number" ticked.
3. Save the three credentials: access token, app secret (App settings, Basic) and a verify token that you make up. They are encrypted and never shown again.
4. Copy the webhook address into the Meta app under WhatsApp, Configuration, with the same verify token. Subscribe to `messages`.
5. Press **Check connection**. It asks Meta about the number and sends nothing.
6. Press **Turn on**. This also asks Meta to deliver the account's messages to your app.
7. Send a message from your phone to the test number.

If no reply arrives, open **System health**. A wrong app secret, a wrong verify token and an expired access token each show their own error there.

## A token that lasts

The token from API Setup expires within hours. When it does, replies fail and the chat goes to a person. Save a new token over the old one; nothing else has to change.

For longer use, create a system user token in Meta Business Settings, System users: assign the app (Manage app) and the WhatsApp account (Manage) to the system user, then generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`.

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
| Customers with a username | Meta may send a user ID instead of a phone number. Replies then go to that ID. If Meta later sends the phone number, a second chat starts |
| Opt-out | STOP or UNSUBSCRIBE, as the whole message, ends all messages from the AI and from staff. Only the customer can lift it, by writing START, SUBSCRIBE or UNSTOP. Erasing the chat keeps the number and its STOP |
| Separate accounts | Each number has its own credentials and belongs to one agent |

## Connection health

Each connected Meta number is checked once an hour, within a minute after a new credential is saved, and again after a refused message, at most every five minutes. The WhatsApp page shows when the access token ends, the last message received, the last reply delivered and what is wrong. A token that ends within 24 hours gives a warning. When a number gets worse, the team receives one email, if email is set up, and System health lists it.

Meta reports the end date only when it can look the token up. That works best with the Meta app ID saved on the number.

## Existing numbers: Coexistence

Coexistence is Meta's official way to use one number in the WhatsApp Business app and through the API. No number is moved or disconnected, and there is no QR workaround of our own.

Ready in the code, tested only against a stand-in for Meta:

- "Connect a number that is already on the WhatsApp Business app" opens Meta's window. The number is saved switched off, and the block on real numbers still applies.
- Signup never registers or deregisters a number.
- When the owner answers in the app (`smb_message_echoes`), the message appears in the inbox and the AI goes silent in that chat. It comes back with "Hand back to AI" or after the agent's inactivity time.
- When the owner disconnects the app (`account_update`, `PARTNER_REMOVED`), the number is switched off here.
- Past chats and contacts are not imported. Meta offers them only within 24 hours of signup.

What Meta must approve first:

1. The app becomes a Tech Provider, or works with a Solution Partner.
2. App review gives advanced access to `whatsapp_business_messaging` and `whatsapp_business_management`.
3. A Facebook Login for Business configuration with Embedded Signup, whose ID is the value below.

Then set `META_APP_ID`, `META_APP_SECRET` and `META_SIGNUP_CONFIG_ID` as Supabase function secrets, add the dashboard's address to the app's allowed domains, and subscribe the app's webhook to `messages`, `smb_message_echoes` and `account_update`. Set `WHATSAPP_PRODUCTION_ENABLED` last. Try it first with a number that is not in daily use.

Still to build: message templates, needed to write to a customer after 24 hours.
