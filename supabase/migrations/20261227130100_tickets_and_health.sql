-- Every request becomes a ticket with a number that staff and the customer can both use.
alter table studio.businesses add column last_ticket integer not null default 0;
alter table studio.handovers
  add column number integer,
  add column resolution text not null default '' check (length(resolution) <= 1000);
update studio.handovers h set number = n.number
  from (select id, row_number() over (partition by business_id order by created_at, id) as number from studio.handovers) n where n.id = h.id;
update studio.businesses b set last_ticket = (select count(*) from studio.handovers h where h.business_id = b.id);

create function studio.number_ticket() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update studio.businesses set last_ticket = last_ticket + 1 where id = new.business_id returning last_ticket into new.number;
  return new;
end $$;
revoke all on function studio.number_ticket() from public;
create trigger number_ticket before insert on studio.handovers for each row execute function studio.number_ticket();
alter table studio.handovers alter column number set not null;
create unique index ticket_number on studio.handovers (business_id, number);

-- What the provider last said about a number and its access token.
alter table studio.channels
  add column checked_at timestamptz,
  add column health_ok boolean,
  add column health_detail text not null default '',
  add column token_expires_at timestamptz,
  add column token_lasts boolean not null default false,
  drop constraint channels_onboarding_check,
  add constraint channels_onboarding_check check (onboarding in ('manual', 'embedded_signup', 'coexistence'));
comment on column studio.channels.checked_at is 'Empty means that a check is due now.';
comment on column studio.channels.token_lasts is 'The provider said that the access token has no end date.';
