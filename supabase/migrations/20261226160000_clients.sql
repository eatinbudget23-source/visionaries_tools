-- Client accounts. A client is one customer of the platform and can own several agents.
-- Each agent stays a row in studio.businesses with its own knowledge, inbox and channels,
-- so row level security still isolates every agent.

create table studio.plans (
  id text primary key check (id ~ '^[a-z][a-z0-9-]{1,39}$'),
  name text not null check (length(name) between 1 and 80),
  max_agents integer not null check (max_agents between 1 and 1000),
  monthly_replies integer not null check (monthly_replies between 0 and 10000000),
  price text not null default '' check (length(price) <= 80),
  created_at timestamptz not null default now()
);
comment on column studio.plans.price is 'Shown to staff only. Nothing is charged automatically.';
insert into studio.plans (id, name, max_agents, monthly_replies) values ('testing', 'Testing', 5, 2000);

create table studio.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(name) between 1 and 120),
  plan_id text not null default 'testing' references studio.plans (id),
  status text not null default 'active' check (status in ('active', 'inactive')),
  created_at timestamptz not null default now()
);

alter table studio.businesses
  add column client_id uuid references studio.clients (id),
  add column retention_days integer not null default 365 check (retention_days between 7 and 3650);
with made as (insert into studio.clients (name) select name from studio.businesses returning id, name)
  update studio.businesses b set client_id = made.id from made where made.name = b.name;
alter table studio.businesses alter column client_id set not null;
create index on studio.businesses (client_id);

-- People. An admin runs the platform. A member sees only the clients they were added to.
alter table studio.staff drop constraint staff_role_check;
update studio.staff set role = 'member' where role <> 'admin';
alter table studio.staff alter column role set default 'member',
  add constraint staff_role_check check (role in ('admin', 'member'));
create table studio.members (
  email text not null references studio.staff (email) on delete cascade,
  client_id uuid not null references studio.clients (id) on delete cascade,
  role text not null check (role in ('manager', 'agent')),
  created_at timestamptz not null default now(),
  primary key (email, client_id)
);
create index on studio.members (client_id);

alter table studio.plans enable row level security;
alter table studio.clients enable row level security;
alter table studio.members enable row level security;

-- Whether the client's plan still covers an AI reply this month.
create function studio.plan_allows_reply() returns boolean
language sql stable security definer set search_path = '' as $$
  select (
    select count(*) from studio.messages m join studio.businesses s on s.id = m.business_id
    where s.client_id = b.client_id and m.author = 'ai' and m.created_at >= date_trunc('month', now())
  ) < p.monthly_replies
  from studio.businesses b join studio.clients c on c.id = b.client_id join studio.plans p on p.id = c.plan_id
  where b.id = studio.current_business()
$$;

-- Deletes chats, their messages and leads once they are older than the agent's retention period.
create function studio.purge_old_data() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from studio.conversations c using studio.businesses b
    where b.id = c.business_id and c.last_message_at < now() - make_interval(days => b.retention_days);
  delete from studio.contacts ct where ct.created_at < now() - interval '1 day'
    and not exists (select 1 from studio.conversations c where c.contact_id = ct.id);
  delete from studio.audit_log where created_at < now() - interval '2 years';
end $$;
revoke all on function studio.plan_allows_reply(), studio.purge_old_data() from public;
grant execute on function studio.plan_allows_reply() to studio_app;

-- WhatsApp: ready for Meta Embedded Signup, where each client connects their own account.
alter table studio.channels
  add column waba_id text not null default '' check (waba_id ~ '^[0-9]*$'),
  add column onboarding text not null default 'manual' check (onboarding in ('manual', 'embedded_signup'));

alter table studio.knowledge_entries drop constraint knowledge_entries_topic_check;
alter table studio.knowledge_entries add constraint knowledge_entries_topic_check check (topic in
  ('general', 'ordering', 'delivery', 'payment', 'pricing', 'cancellation', 'refunds', 'registration',
   'commission', 'payouts', 'support', 'products', 'services', 'appointments', 'hours', 'policies'));

-- OpenAI is the first provider for both agents.
update studio.businesses set ai_provider = 'openai', ai_model = 'gpt-6-luna';
update studio.businesses set
  description = 'Visionaries offers website development, branding and graphic design, and AI automation.',
  intents = '[{"key":"website_development","description":"Someone who needs a website or changes to one"},
    {"key":"branding_design","description":"Someone who needs branding or graphic design"},
    {"key":"ai_automation","description":"Someone interested in AI assistants or automation"},
    {"key":"demo_booking","description":"Someone who wants a demo or a call"},
    {"key":"customer_support","description":"A current client who needs help"}]',
  lead_fields = '[{"key":"name","label":"Full name","required":true},
    {"key":"business_name","label":"Business name","required":false},
    {"key":"phone","label":"Phone number","required":true},
    {"key":"service","label":"Service they need","required":true},
    {"key":"requirements","label":"Project requirements","required":true},
    {"key":"budget","label":"Budget, if they mention one","required":false},
    {"key":"timeline","label":"When they need it","required":false}]'
where slug = 'visionaries';
