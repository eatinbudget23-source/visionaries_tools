-- Every minute: retry failed replies and pick up anything a stopped worker left behind.
-- Normal replies do not wait for this. They are sent right after the message arrives.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create function studio.run_worker() returns void
language plpgsql security definer set search_path = '' as $$
declare w studio.worker;
begin
  select * into w from studio.worker;
  if w.url <> '' and exists (
    select 1 from studio.jobs where (status = 'queued' and run_after <= now()) or (status = 'running' and locked_until < now())
  ) then
    perform net.http_post(url := w.url, body := '{}'::jsonb,
      headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || w.secret),
      timeout_milliseconds := 60000);
  end if;
end $$;
revoke all on function studio.run_worker() from public;

select cron.schedule('studio-worker', '* * * * *', 'select studio.run_worker()');
select cron.schedule('studio-cleanup', '17 3 * * *', $$
  delete from studio.rate_counters where window_start < now() - interval '2 days';
  delete from studio.error_log where created_at < now() - interval '90 days' $$);
