-- STOP or UNSUBSCRIBE on WhatsApp ends all messages to that customer. Only the customer can lift it, by
-- writing START, SUBSCRIBE or UNSTOP. The database enforces this, whichever version of the app is running.
alter table studio.conversations add column opted_out boolean not null default false;
comment on column studio.conversations.opted_out is 'The customer wrote STOP. Only the customer can lift this, by writing START.';

-- The last of these words that the customer wrote decides.
create function studio.wants_no_messages(p_conversation uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((
    select m.body ~* '^\s*(stop|unsubscribe)\s*[.!]?\s*$' from studio.messages m
    where m.conversation_id = p_conversation and m.direction = 'in' and m.body ~* '^\s*(stop|unsubscribe|start|subscribe|unstop)\s*[.!]?\s*$'
    order by m.seq desc limit 1), false)
$$;
revoke all on function studio.wants_no_messages(uuid) from public;
grant execute on function studio.wants_no_messages(uuid) to studio_app;

update studio.conversations set opted_out = true, ai_paused = true where channel_id is not null and studio.wants_no_messages(id);

create function studio.note_opt_out() returns trigger
language plpgsql set search_path = '' as $$
begin
  if studio.wants_no_messages(new.conversation_id) then
    update studio.conversations set opted_out = true, ai_paused = true where id = new.conversation_id and channel_id is not null;
    if found then -- A reply that is waiting for another try is not sent any more.
      update studio.messages set status = 'failed', error = 'The customer wrote STOP' where conversation_id = new.conversation_id and status = 'sending';
    end if;
  else
    update studio.conversations set opted_out = false, ai_paused = (status = 'human') where id = new.conversation_id and opted_out;
  end if;
  return null;
end $$;
create trigger note_opt_out after insert on studio.messages for each row
  when (new.direction = 'in' and new.body ~* '^\s*(stop|unsubscribe|start|subscribe|unstop)\s*[.!]?\s*$') execute function studio.note_opt_out();

create function studio.keep_opt_out() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not new.opted_out then new.opted_out := studio.wants_no_messages(new.id); end if;
  if new.opted_out then new.ai_paused := true; end if;
  return new;
end $$;
create trigger keep_opt_out before update on studio.conversations for each row
  when (old.opted_out or new.opted_out) execute function studio.keep_opt_out();

-- A message with a provider ID was already sent from the WhatsApp Business app, so it is only recorded.
create function studio.refuse_opted_out() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from studio.conversations where id = new.conversation_id and opted_out) then
    raise exception 'The customer wrote STOP, so no message can be sent';
  end if;
  return new;
end $$;
create trigger refuse_opted_out before insert on studio.messages for each row
  when (new.direction = 'out' and new.provider_message_id is null) execute function studio.refuse_opted_out();

-- Erasing the chat, by staff or after the retention time, removes everything except the number and its STOP.
create function studio.erase_opted_out() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from studio.businesses where id = old.business_id) then return old; end if;
  if tg_table_name = 'contacts' then
    if not exists (select 1 from studio.conversations where contact_id = old.id and opted_out) then return old; end if;
    delete from studio.conversations where contact_id = old.id;
    update studio.contacts set name = '' where id = old.id;
    return null;
  end if;
  if not exists (select 1 from studio.contacts where id = old.contact_id) then return old; end if;
  delete from studio.leads where conversation_id = old.id;
  delete from studio.handovers where conversation_id = old.id;
  delete from studio.messages where conversation_id = old.id and seq is distinct from (
    select max(seq) from studio.messages where conversation_id = old.id and direction = 'in' and body ~* '^\s*(stop|unsubscribe)\s*[.!]?\s*$');
  delete from studio.jobs where conversation_id = old.id;
  update studio.conversations set status = 'closed', language = '', intent = '', order_number = '', summary = '', assigned_to = null where id = old.id;
  return null;
end $$;
create trigger erase_opted_out before delete on studio.contacts for each row execute function studio.erase_opted_out();
create trigger erase_opted_out before delete on studio.conversations for each row when (old.opted_out) execute function studio.erase_opted_out();
revoke all on function studio.note_opt_out(), studio.keep_opt_out(), studio.refuse_opted_out(), studio.erase_opted_out() from public;
