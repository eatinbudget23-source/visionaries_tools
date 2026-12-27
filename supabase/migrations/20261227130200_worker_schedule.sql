-- The job that runs every minute now also gives idle chats back to the AI and asks for a check of
-- each connected number once an hour. If the function does not answer, it is asked again at most every
-- five minutes. A check reads the connection from the provider and never uses the AI.
alter table studio.worker add column checks_asked_at timestamptz;

create or replace function studio.run_worker() returns void
language plpgsql security definer set search_path = '' as $$
declare
  w studio.worker;
  replies boolean;
  checks boolean;
begin
  begin
    perform studio.resume_idle_chats();
  exception when others then
    raise warning 'resume_idle_chats: %', sqlerrm; -- A problem here must not stop the replies below.
  end;
  select * into w from studio.worker;
  if w.url is null or w.url = '' then return; end if;
  replies := exists (
    select 1 from studio.jobs where (status = 'queued' and run_after <= now()) or (status = 'running' and locked_until < now()));
  checks := (w.checks_asked_at is null or w.checks_asked_at < now() - interval '5 minutes') and exists (
    select 1 from studio.channels where status = 'active' and provider = 'meta' and (checked_at is null or checked_at < now() - interval '1 hour'));
  if not (replies or checks) then return; end if;
  if checks then update studio.worker set checks_asked_at = now(); end if;
  perform net.http_post(url := w.url, body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || w.secret),
    timeout_milliseconds := 60000);
end $$;
