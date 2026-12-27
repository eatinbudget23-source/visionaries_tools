# Before the first outside client

| Topic | State | Still needed |
|---|---|---|
| Private repository | Public today | Make it private. GitHub Pages stops on a free plan, so move the dashboard to your own hosting first |
| Sign-in | Supabase Auth, staff list, admins and members | Turn off public sign-ups in Supabase. Add two-step sign-in for admins |
| Tenant isolation | Row level security per agent and access checks per client, with tests for every route | Repeat the tests after each schema change |
| Audit log | Settings, approvals, people, takeovers and deletions are recorded for two years | None for the MVP |
| Retention | Each agent keeps chats for a set number of days, 365 by default. A nightly job deletes older chats and leads | Agree the period with each client |
| Deletion on request | A manager can erase one customer's chat and lead | Export of a customer's data |
| Backups | None on Supabase's free plan | A plan with daily backups before real customer data |
| Test and production | One Supabase project for testing | A second project for production, with its own keys |
| Alerts | New requests: dashboard, and email once a Resend key and a sender address (`ALERT_EMAIL_FROM`) are set | Alerts for errors |
| Billing | Plans set limits. Nothing is charged | A payment provider, when you decide to sell |

## What the legal texts must cover

These are points for the person who writes the texts, not legal advice.

**Privacy policy:** who runs the service. What is stored: chat text, phone numbers, names and lead details. Why, and for how long. Who receives it: Supabase, OpenAI or Anthropic, and Meta for WhatsApp. In which countries it is processed. How a person asks for a copy or deletion. That an AI writes the answers.

**Terms:** what each plan includes, fair use, AI mistakes and the client's duty to approve facts, WhatsApp's own rules and charges, who owns the data, ending the service and what then happens to the data.

**Data processing agreement:** needed when a client's customers write to the assistant, because the client decides why the data is used and the platform handles it for them.

Meta also asks for a public privacy policy address and data deletion instructions before app review.
