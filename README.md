# Visionaries Tools

A collection of tools for the Visionaries project.

## Visionaries AI Studio

AI assistants for several businesses from one backend. Each business has its own agent, approved knowledge, inbox, leads, WhatsApp numbers and spending limit. Eat in Budget is the first agent and Visionaries is the second.

| Part | Where | What it does |
|---|---|---|
| Database | `supabase/migrations` | All tables in the `studio` schema, with row level security for every business |
| Backend | `supabase/functions/studio` | One Edge Function: WhatsApp webhooks, browser chat, dashboard API and the retry worker |
| Dashboard | `dashboard` | Staff dashboard, the public demo page (`demo.html`) and the website widget (`widget.js`) |

How a reply is made: the AI drafts an answer from approved knowledge only. Code then checks the draft for numbers without a source, refund promises, order status claims, unapproved links and the wrong script. A draft that fails twice is not sent. The customer is told that the team will reply, and the conversation goes to staff.

### Run it on your computer

You need Node 22 and Postgres.

```bash
npm install
npm run db          # throwaway Postgres on port 54329
npm run dev         # backend on port 8787
npm run dashboard   # dashboard on port 5173, sign in as admin@local.test
```

Without an AI key a scripted stand-in answers. Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in your shell to use a real model. Run `npm test`, `npm run typecheck` and `npm run build` before you push.

### Put it online

Never commit a key. This repository is public.

1. **Database and backend.** With the [Supabase CLI](https://supabase.com/docs/guides/cli):
   ```bash
   supabase link --project-ref <project ref>
   supabase db push
   supabase functions deploy studio
   ```
2. **AI key.** In Supabase, open Edge Functions, then Secrets, and add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.
3. **Dashboard.** In GitHub, set Settings, Pages, Source to "GitHub Actions". Then run the Dashboard workflow. For another Supabase project, change the address and publishable key in `.github/workflows/dashboard.yml`.
4. **First admin.** In Supabase, open Authentication, turn off new sign-ups and add a user. Then run this in the SQL editor:
   ```sql
   insert into studio.staff (email, role) values ('<that email, lowercase>', 'admin');
   ```
5. **Knowledge.** Open the agent in the dashboard and approve the entries that are right. The agent uses nothing else.
6. **WhatsApp.** Under Integrations, add Meta's test number and its three credentials. Copy the webhook address shown there into the Meta app and subscribe to `messages`. Do not use a number that runs on the WhatsApp Business app, because connecting it here can disconnect it there.

| Setting | Default | Meaning |
|---|---|---|
| `DASHBOARD_ORIGIN` | `https://eatinbudget23-source.github.io` | Where the dashboard and demo page are hosted |
| `PLATFORM_MONTHLY_AI_LIMIT_USD` | `10` | AI spending ceiling for all businesses together |
| `META_GRAPH_VERSION` | `v26.0` | Meta Graph API version |

WhatsApp credentials are entered in the dashboard and encrypted in Supabase Vault. They are never shown again.

### Limits to know about

- Staff see handovers in the dashboard only. There are no email or phone alerts yet.
- Images, voice notes and files are not opened. The assistant knows only that one was sent.
- Staff can reply on WhatsApp only within 24 hours of the customer's last message.
- The 360dialog connector has never run against a real 360dialog account.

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
