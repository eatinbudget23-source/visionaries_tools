-- Visionaries AI Studio: core schema.
--
-- Everything lives in the `studio` schema, which the Supabase Data API does not expose.
-- The backend does tenant work as the `studio_app` role with `app.business_id` set, so
-- row level security limits every query to one business even if a WHERE clause is missing.
-- Composite foreign keys stop a row in one business from pointing at a row in another.

create schema if not exists studio;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'studio_app') then
    create role studio_app nologin noinherit;
  end if;
end $$;
grant studio_app to current_user;
grant usage on schema studio to studio_app;

create function studio.current_business() returns uuid
language sql stable set search_path = '' as
$$ select nullif(current_setting('app.business_id', true), '')::uuid $$;

create function studio.touch() returns trigger
language plpgsql set search_path = '' as
$$ begin new.updated_at = now(); return new; end $$;

-- Staff and platform tables ---------------------------------------------------

create table studio.staff (
  email text primary key check (email = lower(email)),
  user_id uuid unique,
  role text not null default 'agent' check (role in ('admin', 'agent')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table studio.ai_models (
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null,
  label text not null,
  input_usd numeric not null,
  cached_input_usd numeric not null,
  cache_write_usd numeric not null,
  output_usd numeric not null,
  verified_on date not null,
  source_url text not null,
  active boolean not null default true,
  primary key (provider, model)
);
comment on table studio.ai_models is 'Prices are USD per million tokens.';

create table studio.messaging_rates (
  provider text primary key,
  usd_per_reply numeric not null,
  free_per_month integer not null,
  verified_on date not null,
  source_url text not null,
  note text not null default ''
);

create table studio.rate_counters (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);

-- One row. The scheduled job uses it to call the function. The function fills in its own address.
create table studio.worker (
  id boolean primary key default true check (id),
  url text not null default '',
  secret text not null default gen_random_uuid()::text || gen_random_uuid()::text
);
insert into studio.worker default values;

-- Businesses ------------------------------------------------------------------

create table studio.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
  status text not null default 'active' check (status in ('active', 'inactive')),
  ai_paused boolean not null default false,
  description text not null default '' check (length(description) <= 2000),
  tone text not null default 'Friendly, professional and concise.' check (length(tone) <= 500),
  greeting text not null default 'Assalam o Alaikum! How can we help you today?' check (length(greeting) <= 500),
  intents jsonb not null default '[]' check (jsonb_typeof(intents) = 'array'),
  lead_fields jsonb not null default '[]' check (jsonb_typeof(lead_fields) = 'array'),
  links jsonb not null default '[]' check (jsonb_typeof(links) = 'array'),
  ai_provider text not null,
  ai_model text not null,
  ai_effort text not null default 'low' check (ai_effort in ('low', 'medium', 'high')),
  monthly_limit_usd numeric not null default 5 check (monthly_limit_usd >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (ai_provider, ai_model) references studio.ai_models (provider, model)
);

create table studio.knowledge_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references studio.businesses (id) on delete cascade,
  topic text not null default 'general' check (topic in
    ('general', 'ordering', 'delivery', 'payment', 'pricing', 'cancellation', 'refunds',
     'registration', 'commission', 'payouts', 'support')),
  title text not null check (length(title) between 1 and 200),
  content text not null check (length(content) between 1 and 4000),
  source text not null default '' check (length(source) <= 500),
  status text not null default 'pending' check (status in ('draft', 'pending', 'approved', 'archived')),
  created_by text not null default '',
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  check ((status = 'approved') = (approved_by is not null and approved_at is not null))
);
create index on studio.knowledge_entries (business_id, status);

-- Changing the words of an approved entry always sends it back for approval.
create function studio.reset_approval() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status = 'approved' and new.status = 'approved'
     and (new.title, new.content, new.topic) is distinct from (old.title, old.content, old.topic) then
    new.status = 'pending';
  end if;
  if new.status <> 'approved' then
    new.approved_by = null;
    new.approved_at = null;
  end if;
  return new;
end $$;
create trigger reset_approval before update on studio.knowledge_entries
  for each row execute function studio.reset_approval();

-- Channels --------------------------------------------------------------------

create table studio.channels (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references studio.businesses (id) on delete cascade,
  provider text not null check (provider in ('meta', 'dialog360')),
  phone_number_id text not null check (phone_number_id ~ '^[0-9]{5,30}$'),
  display_number text not null default '',
  app_id text not null default '',
  is_test boolean not null default true,
  status text not null default 'inactive' check (status in ('active', 'inactive')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  unique (provider, phone_number_id)
);

create table studio.channel_secrets (
  business_id uuid not null,
  channel_id uuid not null,
  kind text not null check (kind in ('access_token', 'app_secret', 'verify_token', 'api_key', 'webhook_token')),
  vault_id uuid not null,
  updated_at timestamptz not null default now(),
  primary key (channel_id, kind),
  foreign key (business_id, channel_id) references studio.channels (business_id, id) on delete cascade
);

-- Conversations ---------------------------------------------------------------

create table studio.web_links (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references studio.businesses (id) on delete cascade,
  kind text not null check (kind in ('demo', 'widget')),
  token text not null unique check (length(token) >= 20),
  label text not null default '' check (length(label) <= 120),
  active boolean not null default true,
  expires_at timestamptz,
  daily_message_limit integer not null default 100 check (daily_message_limit between 1 and 5000),
  session_message_limit integer not null default 30 check (session_message_limit between 1 and 200),
  allowed_origins text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);

create table studio.contacts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references studio.businesses (id) on delete cascade,
  kind text not null check (kind in ('whatsapp', 'web')),
  external_id text not null,
  name text not null default '',
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, kind, external_id)
);

create table studio.conversations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references studio.businesses (id) on delete cascade,
  contact_id uuid not null,
  channel_id uuid,
  web_link_id uuid,
  session_hash text unique,
  status text not null default 'open' check (status in ('open', 'waiting', 'human', 'closed')),
  ai_paused boolean not null default false,
  language text not null default '',
  intent text not null default '',
  order_number text not null default '',
  summary text not null default '',
  assigned_to text,
  last_customer_at timestamptz,
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, contact_id) references studio.contacts (business_id, id) on delete cascade,
  foreign key (business_id, channel_id) references studio.channels (business_id, id),
  foreign key (business_id, web_link_id) references studio.web_links (business_id, id),
  check ((channel_id is null) <> (web_link_id is null)),
  check ((web_link_id is null) = (session_hash is null))
);
create unique index one_conversation_per_whatsapp_contact
  on studio.conversations (channel_id, contact_id) where channel_id is not null;
create index on studio.conversations (business_id, last_message_at desc);

create table studio.jobs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  conversation_id uuid not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  run_after timestamptz not null default now(),
  attempts integer not null default 0,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, conversation_id) references studio.conversations (business_id, id) on delete cascade
);
create unique index one_queued_job on studio.jobs (conversation_id) where status = 'queued';
create unique index one_running_job on studio.jobs (conversation_id) where status = 'running';
create index on studio.jobs (run_after) where status in ('queued', 'running');

create table studio.messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  business_id uuid not null,
  conversation_id uuid not null,
  job_id uuid,
  direction text not null check (direction in ('in', 'out')),
  author text not null check (author in ('customer', 'ai', 'staff', 'system')),
  staff_email text,
  kind text not null default 'text',
  body text not null,
  provider_message_id text,
  status text not null default 'received'
    check (status in ('received', 'sending', 'sent', 'delivered', 'read', 'failed', 'unconfirmed')),
  error text,
  answered boolean not null default false,
  knowledge_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (business_id, id),
  -- Duplicate protection: Meta can deliver the same message more than once.
  unique (business_id, provider_message_id),
  foreign key (business_id, conversation_id) references studio.conversations (business_id, id) on delete cascade,
  foreign key (business_id, job_id) references studio.jobs (business_id, id)
);
create index on studio.messages (conversation_id, seq);
create unique index one_reply_per_job on studio.messages (job_id) where job_id is not null;

create table studio.leads (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  conversation_id uuid not null,
  kind text not null check (kind in ('seller', 'customer')),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  status text not null default 'collecting' check (status in ('collecting', 'qualified', 'contacted', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  unique (conversation_id, kind),
  foreign key (business_id, conversation_id) references studio.conversations (business_id, id) on delete cascade
);
create index on studio.leads (business_id, status);

create table studio.handovers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  conversation_id uuid not null,
  reason text not null,
  details text not null default '',
  order_number text not null default '',
  status text not null default 'open' check (status in ('open', 'taken', 'resolved')),
  handled_by text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (business_id, id),
  foreign key (business_id, conversation_id) references studio.conversations (business_id, id) on delete cascade
);
create unique index one_live_handover on studio.handovers (conversation_id) where status <> 'resolved';

create table studio.usage_events (
  id bigint generated always as identity primary key,
  business_id uuid not null references studio.businesses (id) on delete cascade,
  conversation_id uuid,
  kind text not null check (kind in ('ai', 'message')),
  provider text not null,
  model text not null default '',
  input_tokens integer not null default 0,
  cached_input_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd numeric not null default 0,
  created_at timestamptz not null default now()
);
create index on studio.usage_events (business_id, created_at);

-- Logs ------------------------------------------------------------------------

create table studio.error_log (
  id bigint generated always as identity primary key,
  business_id uuid references studio.businesses (id) on delete cascade,
  source text not null,
  message text not null,
  created_at timestamptz not null default now()
);
create index on studio.error_log (created_at desc);

create table studio.audit_log (
  id bigint generated always as identity primary key,
  business_id uuid references studio.businesses (id) on delete set null,
  actor text not null,
  action text not null,
  subject text not null default '',
  created_at timestamptz not null default now()
);
create index on studio.audit_log (created_at desc);

-- updated_at ------------------------------------------------------------------

do $$ declare t text; begin
  foreach t in array array['businesses', 'knowledge_entries', 'channels', 'web_links', 'conversations', 'jobs', 'leads'] loop
    execute format('create trigger touch before update on studio.%I for each row execute function studio.touch()', t);
  end loop;
end $$;

-- Row level security ----------------------------------------------------------
-- Every table has it on. Only studio_app gets policies, always limited to one business.

do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'studio' loop
    execute format('alter table studio.%I enable row level security', t);
  end loop;
  foreach t in array array['knowledge_entries', 'channels', 'channel_secrets', 'web_links', 'contacts',
    'conversations', 'jobs', 'messages', 'leads', 'handovers', 'usage_events', 'error_log', 'audit_log'] loop
    execute format('create policy one_business on studio.%I to studio_app
      using (business_id = (select studio.current_business()))
      with check (business_id = (select studio.current_business()))', t);
  end loop;
end $$;
create policy one_business on studio.businesses to studio_app
  using (id = (select studio.current_business()))
  with check (id = (select studio.current_business()));
create policy read_prices on studio.ai_models for select to studio_app using (true);
create policy read_rates on studio.messaging_rates for select to studio_app using (true);

grant select, update on studio.businesses to studio_app;
grant select, insert, update on studio.knowledge_entries, studio.channels, studio.web_links, studio.contacts,
  studio.conversations, studio.jobs, studio.messages, studio.leads, studio.handovers to studio_app;
grant select on studio.channel_secrets to studio_app;
grant select, insert on studio.usage_events, studio.error_log, studio.audit_log to studio_app;
grant select on studio.ai_models, studio.messaging_rates to studio_app;
grant usage on all sequences in schema studio to studio_app;

-- Secrets ---------------------------------------------------------------------
-- Values are encrypted in Supabase Vault. These two functions are the only way in and out,
-- and both refuse a channel that is not in the current business.

create function studio.set_channel_secret(p_channel uuid, p_kind text, p_value text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_business uuid := studio.current_business();
  v_vault uuid;
begin
  if not exists (select 1 from studio.channels where id = p_channel and business_id = v_business) then
    raise exception 'channel not found';
  end if;
  select vault_id into v_vault from studio.channel_secrets where channel_id = p_channel and kind = p_kind;
  if v_vault is null then
    v_vault := vault.create_secret(p_value, format('studio/%s/%s', p_channel, p_kind), 'Visionaries AI Studio channel');
    insert into studio.channel_secrets (business_id, channel_id, kind, vault_id)
      values (v_business, p_channel, p_kind, v_vault);
  else
    perform vault.update_secret(v_vault, p_value);
    update studio.channel_secrets set updated_at = now() where channel_id = p_channel and kind = p_kind;
  end if;
end $$;

create function studio.get_channel_secret(p_channel uuid, p_kind text) returns text
language sql stable security definer set search_path = '' as $$
  select d.decrypted_secret
  from studio.channel_secrets s join vault.decrypted_secrets d on d.id = s.vault_id
  where s.channel_id = p_channel and s.kind = p_kind and s.business_id = studio.current_business()
$$;

-- Counts a hit and says whether it is still within the limit.
create function studio.hit(p_key text, p_seconds integer, p_limit integer) returns boolean
language sql security definer set search_path = '' as $$
  insert into studio.rate_counters as c (key, window_start, hits)
  values (p_key, to_timestamp(floor(extract(epoch from now()) / p_seconds) * p_seconds), 1)
  on conflict (key, window_start) do update set hits = c.hits + 1
  returning c.hits <= p_limit
$$;

-- One number across all businesses, so a tenant query can respect the platform-wide ceiling.
create function studio.platform_ai_spend() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(cost_usd), 0) from studio.usage_events
  where kind = 'ai' and created_at >= date_trunc('month', now())
$$;

revoke all on all functions in schema studio from public;
grant execute on function studio.current_business(), studio.set_channel_secret(uuid, text, text),
  studio.get_channel_secret(uuid, text), studio.hit(text, integer, integer),
  studio.platform_ai_spend() to studio_app;
