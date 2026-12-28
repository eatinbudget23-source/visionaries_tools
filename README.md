# Visionaries Tools

A collection of tools for the Visionaries project.

## Visionaries AI Studio

A multi-tenant platform where businesses create, train and manage AI agents. Website chat and WhatsApp are the first two channels. A client can own several agents. Each agent has its own approved knowledge, inbox, leads, website chat, WhatsApp numbers and spending limit. Clients sign in and see only their own agents. Eat in Budget and Visionaries are the first two.

| Part | Where | What it does |
|---|---|---|
| Database | `supabase/migrations` | All tables in the `studio` schema, with row level security for every business |
| Backend | `supabase/functions/studio` | One Edge Function: WhatsApp webhooks, browser chat, dashboard API and the retry worker |
| Dashboard | `dashboard` | Dashboard for you and your clients, the public demo page (`demo.html`) and the website widget (`widget.js`) |
| WordPress plugins | `wordpress` | Visionaries AI Assistant, a thin connection to the website widget, and Visionaries AI Studio Dashboard, which opens the dashboard in your own WordPress admin |

How a reply is made: the AI drafts an answer from approved knowledge only. Code then checks the draft for numbers without a source, refund promises, order status claims, unapproved links and the wrong script. A draft that fails twice is not sent. The customer is told that the team will reply, and the conversation goes to staff.

### Run it on your computer

You need Node 22 and Postgres.

```bash
npm install
npm run db          # throwaway Postgres on port 54329
npm run dev         # backend on port 8787
npm run dashboard   # dashboard on port 5173, sign in as admin@local.test or client@local.test
```

Without an AI key a scripted stand-in answers. Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in your shell to use a real model. Run `npm test`, `npm run typecheck` and `npm run build` before you push.

### Put it online

Never commit a secret key.

1. **Database and backend.** With the [Supabase CLI](https://supabase.com/docs/guides/cli):
   ```bash
   supabase link --project-ref <project ref>
   supabase db push
   supabase functions deploy studio
   ```
2. **AI key.** In Supabase, open Edge Functions, then Secrets, and add `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or both.
3. **Dashboard and WordPress plugin.** Run `npm run release`. It writes the ZIP files to `dist`. See [hosting](docs/hosting.md).
4. **First admin.** In Supabase, open Authentication, turn off new sign-ups and add a user. Then run this in the SQL editor:
   ```sql
   insert into studio.staff (email, role) values ('<that email, lowercase>', 'admin');
   ```
   Add everyone else in the dashboard under Clients and plans, or Team.
5. **Knowledge.** Open the agent in the dashboard and approve the entries that are right. The agent uses nothing else.

| Setting in Supabase secrets | Default | Meaning |
|---|---|---|
| `DASHBOARD_ORIGIN` | `https://eatinbudget23-source.github.io` and `https://ai.wevisionaries.com` | Addresses of the dashboard, separated by commas |
| `PLATFORM_MONTHLY_AI_LIMIT_USD` | `10` | AI spending ceiling for all agents together |
| `WHATSAPP_PRODUCTION_ENABLED` | off | `true` allows real WhatsApp numbers |
| `META_GRAPH_VERSION` | `v26.0` | Meta Graph API version |

### Guides

- [Hosting the dashboard on Hostinger](docs/hosting.md)
- [Website chat: WordPress plugin and JavaScript](docs/website-chat.md)
- [WhatsApp: test number, rules and Embedded Signup](docs/whatsapp.md)
- [Before the first outside client](docs/commercial-readiness.md)

### Limits to know about

- New requests alert staff in the open dashboard. Email alerts start once `RESEND_API_KEY` is set as a function secret. There are no phone alerts yet.
- Images, voice notes and files are not opened. The assistant knows only that one was sent.
- The AI cannot see orders or calendars, so orders and bookings always go to a person.
- The 360dialog connector is optional and has never run against a real 360dialog account.

## Claude Code MCP servers

This repository ships a project-level MCP configuration in [`.mcp.json`](.mcp.json) so that every Claude Code session opened in it has access to the same servers.

| Server   | Transport | URL                            | Purpose                                              |
|----------|-----------|--------------------------------|------------------------------------------------------|
| context7 | HTTP      | `https://mcp.context7.com/mcp` | Up-to-date documentation for libraries and frameworks |

Claude Code asks you to approve project-scoped servers the first time they load. You can check their status with:

```bash
claude mcp list
```

### Secrets

No API keys or credentials are stored in this repository. Context7 works without a key at the default rate limits. If you want higher limits, supply a key through your own environment or user-level Claude Code configuration — never commit it here.

### Cloud sessions

In Claude Code cloud sessions, the environment's network policy must allow `mcp.context7.com` for the server to connect.
