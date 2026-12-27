-- The job that runs every minute now also gives idle chats back to the AI and asks for a check of
-- each connected number once an hour.
create or replace function studio.run_worker() returns void
language plpgsql security definer set search_path = '' as $$
declare w studio.worker;
begin
  perform studio.resume_idle_chats();
  select * into w from studio.worker;
  if w.url <> '' and (exists (
    select 1 from studio.jobs where (status = 'queued' and run_after <= now()) or (status = 'running' and locked_until < now())
  ) or exists (
    select 1 from studio.channels where status = 'active' and provider = 'meta' and (checked_at is null or checked_at < now() - interval '1 hour')
  )) then
    perform net.http_post(url := w.url, body := '{}'::jsonb,
      headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || w.secret),
      timeout_milliseconds := 60000);
  end if;
end $$;
