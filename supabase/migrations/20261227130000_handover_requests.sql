-- A request for the team and a person taking over are two different things. A pending request
-- leaves the AI answering. Only a person who takes over, or a spending limit, pauses it.

-- One chat can have several requests at once, such as a late order and a refund for another one.
drop index studio.one_live_handover;
create unique index one_live_request on studio.handovers (conversation_id, reason, order_number) where status <> 'resolved';
alter table studio.handovers add column alerted_at timestamptz;
update studio.handovers set alerted_at = created_at;

alter table studio.conversations
  add column paused_at timestamptz,
  add column opted_out boolean not null default false;
comment on column studio.conversations.paused_at is 'When the AI was paused, or when staff last did something in the chat.';
update studio.conversations set paused_at = now() where ai_paused;

alter table studio.businesses
  add column resume_after_minutes integer check (resume_after_minutes between 5 and 10080),
  add column alert_emails text[] not null default '{}' check (cardinality(alert_emails) <= 10);
comment on column studio.businesses.resume_after_minutes is 'The AI takes a chat back after staff were inactive this long. Empty means never.';

-- Gives chats back to the AI after staff were inactive, and queues an answer to what the customer
-- wrote in the meantime. Requests stay open. A customer who opted out is never picked up again.
create function studio.resume_idle_chats() returns void
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  for c in
    update studio.conversations v set ai_paused = false, assigned_to = null, paused_at = null,
      status = case when exists (select 1 from studio.handovers h where h.conversation_id = v.id and h.status <> 'resolved') then 'waiting' else 'open' end
    from studio.businesses b
    where b.id = v.business_id and b.resume_after_minutes is not null and v.ai_paused and not v.opted_out and v.status <> 'closed'
      and v.paused_at < now() - make_interval(mins => b.resume_after_minutes)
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
