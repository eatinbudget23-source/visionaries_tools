-- A request for the team and a person taking over are two different things. A pending request
-- leaves the AI answering. Only a person who takes over, or a spending limit, pauses it.

-- One chat can have several requests at once, such as a late order and a refund for another one.
drop index studio.one_live_handover;
create unique index one_live_request on studio.handovers (conversation_id, reason, order_number) nulls not distinct where status <> 'resolved';
alter table studio.handovers add column alerted_at timestamptz;
update studio.handovers set alerted_at = created_at;

alter table studio.conversations
  add column paused_at timestamptz,
  add column paused_for text check (paused_for in ('human', 'limit')),
  add column opted_out boolean not null default false;
comment on column studio.conversations.paused_at is 'When the AI was paused, or when staff last did something in the chat.';
comment on column studio.conversations.paused_for is 'human: a person has the chat. limit: a spending or plan limit was reached. Empty on a paused chat means unknown, and then only staff can resume it.';
comment on column studio.conversations.opted_out is 'The customer wrote STOP. Only staff can clear this.';
update studio.conversations c set paused_at = now(),
  paused_for = case when status = 'human' then 'human'
    when exists (select 1 from studio.handovers h where h.conversation_id = c.id and h.status <> 'resolved' and h.reason in ('spending_limit', 'plan_limit')) then 'limit' end
where ai_paused;

-- A STOP on WhatsApp counts until staff hand the chat back to the AI, also where staff only closed the chat since.
update studio.conversations c set opted_out = true, ai_paused = true, paused_at = coalesce(paused_at, now())
where channel_id is not null and exists (
  select 1 from studio.messages m where m.conversation_id = c.id and m.direction = 'in' and m.body ~* '^\s*(stop|unsubscribe)\s*[.!]?\s*$'
    and not exists (select 1 from studio.audit_log a where a.subject = c.id::text and a.action = 'conversation.resume_ai' and a.created_at > m.created_at));

-- The database keeps to it whichever version of the app is running.
create function studio.note_opt_out() returns trigger
language plpgsql set search_path = '' as $$
begin
  update studio.conversations set opted_out = true, ai_paused = true where id = new.conversation_id and channel_id is not null;
  return null;
end $$;
create trigger note_opt_out after insert on studio.messages for each row
  when (new.direction = 'in' and new.body ~* '^\s*(stop|unsubscribe)\s*[.!]?\s*$') execute function studio.note_opt_out();
create function studio.keep_opt_out() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.ai_paused := true;
  return new;
end $$;
create trigger keep_opt_out before update on studio.conversations for each row
  when (new.opted_out and not new.ai_paused) execute function studio.keep_opt_out();
revoke all on function studio.note_opt_out(), studio.keep_opt_out() from public;

alter table studio.businesses
  add column resume_after_minutes integer check (resume_after_minutes between 5 and 10080),
  add column alert_emails text[] not null default '{}' check (cardinality(alert_emails) <= 10);
comment on column studio.businesses.resume_after_minutes is 'The AI takes a chat back after staff were inactive this long. Empty means never.';

-- Gives chats back to the AI after staff were inactive, and queues an answer to what the customer
-- wrote in the meantime. Requests stay open. Only a chat that a person took over comes back by itself.
-- One that a limit paused, that is over a limit now, or whose customer opted out, waits for staff.
create function studio.resume_idle_chats() returns void
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  for c in
    update studio.conversations v set ai_paused = false, assigned_to = null, paused_at = null, paused_for = null,
      status = case when exists (select 1 from studio.handovers h where h.conversation_id = v.id and h.status <> 'resolved') then 'waiting' else 'open' end
    from studio.businesses b
    where b.id = v.business_id and b.resume_after_minutes is not null and v.ai_paused
      and v.paused_for = 'human' and not v.opted_out and v.status <> 'closed'
      and v.paused_at < now() - make_interval(mins => b.resume_after_minutes)
      and not exists (select 1 from studio.handovers h where h.conversation_id = v.id and h.status <> 'resolved' and h.reason in ('spending_limit', 'plan_limit'))
      and (select coalesce(sum(u.cost_usd), 0) from studio.usage_events u
        where u.business_id = b.id and u.created_at >= date_trunc('month', now())) < b.monthly_limit_usd
      and (select count(*) from studio.messages m join studio.businesses s on s.id = m.business_id
        where s.client_id = b.client_id and m.author = 'ai' and m.created_at >= date_trunc('month', now()))
        < (select p.monthly_replies from studio.clients k join studio.plans p on p.id = k.plan_id where k.id = b.client_id)
    returning v.id, v.business_id
  loop
    update studio.handovers set status = 'open', handled_by = null where conversation_id = c.id and status = 'taken';
    insert into studio.jobs (business_id, conversation_id)
      select c.business_id, c.id where exists (
        select 1 from studio.messages m where m.conversation_id = c.id and m.direction = 'in' and not m.answered and m.created_at > now() - interval '24 hours')
      on conflict (conversation_id) where status = 'queued' do nothing;
    insert into studio.audit_log (business_id, actor, action, subject) values (c.business_id, 'automatic', 'conversation.resume_after_inactivity', c.id::text);
  end loop;
end $$;
revoke all on function studio.resume_idle_chats() from public;
