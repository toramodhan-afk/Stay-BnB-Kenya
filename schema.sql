create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null default '',
  last_name text not null default '',
  phone text,
  account_type text not null default 'guest'
    check (account_type in ('guest', 'host')),
  account_status text not null default 'active'
    check (account_status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.listings (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles (id) on delete cascade,
  title text not null check (length(trim(title)) between 5 and 140),
  description text not null check (length(trim(description)) between 20 and 10000),
  property_type text not null
    check (property_type in ('apartment', 'house', 'villa', 'cottage', 'studio', 'other')),
  county text not null check (length(trim(county)) between 1 and 100),
  city text not null check (length(trim(city)) between 1 and 100),
  neighborhood text not null check (length(trim(neighborhood)) between 1 and 160),
  bedrooms smallint not null check (bedrooms between 0 and 50),
  bathrooms numeric(4, 1) not null check (bathrooms > 0 and bathrooms <= 50),
  max_guests smallint not null check (max_guests between 1 and 100),
  price_per_night_kes integer not null check (price_per_night_kes > 0),
  instant_book boolean not null default false,
  cover_image_url text check (cover_image_url is null or cover_image_url ~* '^https://'),
  photo_urls text[] not null default '{}',
  status text not null default 'pending'
    check (status in ('pending', 'published', 'rejected', 'archived')),
  is_verified boolean not null default false,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists account_status text not null default 'active';
alter table public.profiles
  drop constraint if exists profiles_account_status_check;
alter table public.profiles
  add constraint profiles_account_status_check
  check (account_status in ('active', 'suspended'));

alter table public.listings
  drop constraint if exists listings_status_check;
alter table public.listings
  add constraint listings_status_check
  check (status in ('pending', 'published', 'rejected', 'archived'));

alter table public.listings
  add column if not exists is_verified boolean not null default false;
alter table public.listings
  add column if not exists verified_at timestamptz;
grant usage on schema public to anon, authenticated;

create index if not exists listings_public_created_idx
  on public.listings (created_at desc, id desc)
  where status = 'published';

create index if not exists listings_public_city_idx
  on public.listings (city, created_at desc, id desc)
  where status = 'published';

create index if not exists listings_public_county_idx
  on public.listings (county, created_at desc, id desc)
  where status = 'published';

create index if not exists listings_public_type_idx
  on public.listings (property_type, created_at desc, id desc)
  where status = 'published';

create index if not exists listings_public_price_idx
  on public.listings (price_per_night_kes)
  where status = 'published';

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, first_name, last_name, phone, account_type)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'first_name', ''),
    coalesce(new.raw_user_meta_data ->> 'last_name', ''),
    nullif(new.raw_user_meta_data ->> 'phone', ''),
    case
      when new.raw_user_meta_data ->> 'account_type' = 'host' then 'host'
      else 'guest'
    end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists listings_set_updated_at on public.listings;
create trigger listings_set_updated_at
  before update on public.listings
  for each row execute function public.set_updated_at();

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.listings enable row level security;

drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

drop policy if exists "Users can update their own contact details" on public.profiles;
create policy "Users can update their own contact details"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "Published listings are public; hosts can read their own" on public.listings;
create policy "Published listings are public; hosts can read their own"
  on public.listings for select
  to anon, authenticated
  using (
    status = 'published'
    or host_id = (select auth.uid())
  );

drop policy if exists "Hosts can submit listings for review" on public.listings;
create policy "Hosts can submit listings for review"
  on public.listings for insert
  to authenticated
  with check (
    host_id = (select auth.uid())
    and status = 'pending'
    and exists (
      select 1
      from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.account_type = 'host'
        and profiles.account_status = 'active'
    )
  );

drop policy if exists "Hosts can edit pending listings" on public.listings;
create policy "Hosts can edit pending listings"
  on public.listings for update
  to authenticated
  using (
    host_id = (select auth.uid())
    and status = 'pending'
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.account_status = 'active'
    )
  )
  with check (
    host_id = (select auth.uid())
    and status = 'pending'
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.account_status = 'active'
    )
  );

drop policy if exists "Hosts can remove pending listings" on public.listings;
create policy "Hosts can remove pending listings"
  on public.listings for delete
  to authenticated
  using (
    host_id = (select auth.uid())
    and status = 'pending'
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.account_status = 'active'
    )
  );

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (first_name, last_name, phone) on public.profiles to authenticated;

revoke all on public.listings from anon, authenticated;
grant select on public.listings to anon, authenticated;
grant insert, update, delete on public.listings to authenticated;

create extension if not exists btree_gist with schema extensions;

create table if not exists public.calendar_sources (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  label text not null check (length(trim(label)) between 1 and 100),
  feed_url text not null check (feed_url ~* '^https://'),
  active boolean not null default true,
  etag text,
  last_modified text,
  next_sync_at timestamptz not null default now(),
  last_synced_at timestamptz,
  last_sync_error text,
  created_at timestamptz not null default now(),
  unique (listing_id, label)
);

create table if not exists public.availability_blocks (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  source_id uuid not null references public.calendar_sources (id) on delete cascade,
  external_uid text not null,
  start_date date not null,
  end_date date not null,
  last_seen_at timestamptz not null default now(),
  check (end_date > start_date),
  unique (source_id, external_uid)
);

create index if not exists availability_blocks_listing_dates_idx
  on public.availability_blocks using gist
  (listing_id, daterange(start_date, end_date, '[)'));

create table if not exists public.calendar_exports (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  guest_id uuid not null references public.profiles (id) on delete cascade,
  check_in date not null,
  check_out date not null,
  guest_count smallint not null check (guest_count > 0),
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'cancelled', 'expired')),
  hold_expires_at timestamptz,
  created_at timestamptz not null default now(),
  check (check_out > check_in),
  constraint bookings_no_overlapping_stays
    exclude using gist (
      listing_id with =,
      (daterange(check_in, check_out, '[)')) with &&
    )
    where (status in ('pending', 'confirmed'))
);

create index if not exists calendar_sources_listing_idx
  on public.calendar_sources (listing_id, active);
create index if not exists calendar_sources_due_idx
  on public.calendar_sources (next_sync_at, id)
  where active;
create index if not exists bookings_guest_created_idx
  on public.bookings (guest_id, created_at desc);
create index if not exists bookings_listing_status_dates_idx
  on public.bookings (listing_id, status, check_in, check_out);

create or replace function public.create_calendar_export()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.calendar_exports (listing_id)
  values (new.id)
  on conflict (listing_id) do nothing;
  return new;
end;
$$;

drop trigger if exists listings_create_calendar_export on public.listings;
create trigger listings_create_calendar_export
  after insert on public.listings
  for each row execute function public.create_calendar_export();

insert into public.calendar_exports (listing_id)
select id from public.listings
on conflict (listing_id) do nothing;

alter table public.calendar_sources enable row level security;
alter table public.availability_blocks enable row level security;
alter table public.calendar_exports enable row level security;
alter table public.bookings enable row level security;

drop policy if exists "Hosts can manage their calendar sources" on public.calendar_sources;
create policy "Hosts can manage their calendar sources"
  on public.calendar_sources for all
  to authenticated
  using (
    exists (
      select 1 from public.listings
      join public.profiles on profiles.id = listings.host_id
      where listings.id = calendar_sources.listing_id
        and listings.host_id = (select auth.uid())
        and profiles.account_status = 'active'
    )
  )
  with check (
    exists (
      select 1 from public.listings
      join public.profiles on profiles.id = listings.host_id
      where listings.id = calendar_sources.listing_id
        and listings.host_id = (select auth.uid())
        and profiles.account_type = 'host'
        and profiles.account_status = 'active'
    )
  );

drop policy if exists "Published availability dates are public" on public.availability_blocks;
create policy "Published availability dates are public"
  on public.availability_blocks for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.listings
      where listings.id = availability_blocks.listing_id
        and (
          listings.status = 'published'
          or listings.host_id = (select auth.uid())
        )
    )
  );

drop policy if exists "Hosts can read their calendar export tokens" on public.calendar_exports;
create policy "Hosts can read their calendar export tokens"
  on public.calendar_exports for select
  to authenticated
  using (
    exists (
      select 1 from public.listings
      join public.profiles on profiles.id = listings.host_id
      where listings.id = calendar_exports.listing_id
        and listings.host_id = (select auth.uid())
        and profiles.account_status = 'active'
    )
  );

drop policy if exists "Guests and hosts can read their bookings" on public.bookings;
create policy "Guests and hosts can read their bookings"
  on public.bookings for select
  to authenticated
  using (
    guest_id = (select auth.uid())
    or exists (
      select 1 from public.listings
      where listings.id = bookings.listing_id
        and listings.host_id = (select auth.uid())
    )
  );

revoke all on public.calendar_sources, public.availability_blocks,
  public.calendar_exports, public.bookings from anon, authenticated;
grant select (id, listing_id, label, feed_url, active, last_synced_at,
  last_sync_error, created_at) on public.calendar_sources to authenticated;
grant insert (listing_id, label, feed_url) on public.calendar_sources to authenticated;
grant update (label, feed_url, active) on public.calendar_sources to authenticated;
grant delete on public.calendar_sources to authenticated;
grant select (listing_id, start_date, end_date)
  on public.availability_blocks to anon, authenticated;
grant select on public.calendar_exports, public.bookings to authenticated;

create or replace function public.replace_calendar_feed_events(
  p_source_id uuid,
  p_events jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_listing_id uuid;
  v_sync_time timestamptz := now();
  v_conflicts integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_events is null or jsonb_typeof(p_events) is distinct from 'array'
    or jsonb_array_length(p_events) > 5000 then
    raise exception 'Calendar event payload is invalid or too large';
  end if;

  select listing_id into v_listing_id
  from public.calendar_sources
  where id = p_source_id and active
  for update;
  if not found then
    raise exception 'Calendar source not found or inactive';
  end if;

  perform 1 from public.listings where id = v_listing_id for update;

  insert into public.availability_blocks (
    listing_id, source_id, external_uid, start_date, end_date, last_seen_at
  )
  select
    v_listing_id,
    p_source_id,
    event.external_uid,
    event.start_date,
    event.end_date,
    v_sync_time
  from jsonb_to_recordset(p_events) as event(
    external_uid text,
    start_date date,
    end_date date
  )
  on conflict (source_id, external_uid) do update
  set start_date = excluded.start_date,
      end_date = excluded.end_date,
      last_seen_at = excluded.last_seen_at;

  delete from public.availability_blocks
  where source_id = p_source_id and last_seen_at < v_sync_time;

  select count(*) into v_conflicts
  from public.availability_blocks as blocks
  join public.bookings as stays
    on stays.listing_id = blocks.listing_id
    and stays.status in ('pending', 'confirmed')
    and (stays.status = 'confirmed' or stays.hold_expires_at > v_sync_time)
    and daterange(stays.check_in, stays.check_out, '[)')
      && daterange(blocks.start_date, blocks.end_date, '[)')
  where blocks.source_id = p_source_id;

  update public.calendar_sources
  set last_synced_at = v_sync_time,
      next_sync_at = v_sync_time + interval '15 minutes',
      last_sync_error = case
        when v_conflicts > 0 then 'Calendar dates overlap an active Stay BNB booking.'
        else null
      end
  where id = p_source_id;

  return v_conflicts;
end;
$$;

create or replace function public.claim_calendar_sources(p_limit integer default 300)
returns table (
  id uuid,
  listing_id uuid,
  feed_url text,
  etag text,
  last_modified text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_limit < 1 or p_limit > 300 then
    raise exception 'Claim size must be between 1 and 300';
  end if;

  return query
  with due as (
    select sources.id
    from public.calendar_sources as sources
    where sources.active and sources.next_sync_at <= now()
    order by sources.next_sync_at, sources.id
    for update skip locked
    limit p_limit
  )
  update public.calendar_sources as sources
  set next_sync_at = now() + interval '15 minutes'
  from due
  where sources.id = due.id
  returning sources.id, sources.listing_id, sources.feed_url,
    sources.etag, sources.last_modified;
end;
$$;

create or replace function public.request_booking(
  p_listing_id uuid,
  p_check_in date,
  p_check_out date,
  p_guest_count smallint
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guest_id uuid := auth.uid();
  v_max_guests smallint;
  v_booking_id uuid;
begin
  if v_guest_id is null then
    raise exception 'Sign in as a guest to request a booking';
  end if;
  if coalesce((select account_type from public.profiles where id = v_guest_id), '') <> 'guest' then
    raise exception 'Only guest accounts can request bookings';
  end if;
  if coalesce((select account_status from public.profiles where id = v_guest_id), '') <> 'active' then
    raise exception 'This account is suspended';
  end if;
  if p_check_in is null or p_check_out is null
    or p_check_in < current_date or p_check_out <= p_check_in then
    raise exception 'Choose valid future check-in and check-out dates';
  end if;
  if p_guest_count is null or p_guest_count < 1 then
    raise exception 'Guest count must be at least one';
  end if;

  select max_guests into v_max_guests
  from public.listings
  where id = p_listing_id and status = 'published'
  for update;
  if not found then
    raise exception 'This listing is not available';
  end if;
  if p_guest_count > v_max_guests then
    raise exception 'Guest count exceeds this listing capacity';
  end if;

  update public.bookings
  set status = 'expired'
  where listing_id = p_listing_id
    and status = 'pending'
    and hold_expires_at <= now();

  if exists (
    select 1 from public.availability_blocks
    where listing_id = p_listing_id
      and start_date < p_check_out
      and end_date > p_check_in
  ) then
    raise exception 'Those dates are blocked by the host calendar';
  end if;

  insert into public.bookings (
    listing_id, guest_id, check_in, check_out, guest_count,
    status, hold_expires_at
  )
  values (
    p_listing_id, v_guest_id, p_check_in, p_check_out, p_guest_count,
    'pending', now() + interval '15 minutes'
  )
  returning id into v_booking_id;

  return v_booking_id;
exception
  when exclusion_violation then
    raise exception 'Those dates were just booked. Please choose different dates';
end;
$$;

revoke all on function public.replace_calendar_feed_events(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_calendar_feed_events(uuid, jsonb) to service_role;
revoke all on function public.claim_calendar_sources(integer) from public, anon, authenticated;
grant execute on function public.claim_calendar_sources(integer) to service_role;
revoke all on function public.request_booking(uuid, date, date, smallint) from public, anon;
grant execute on function public.request_booking(uuid, date, date, smallint) to authenticated;

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.listing_inspections (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  storage_path text not null unique,
  caption text not null default '',
  uploaded_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

create table if not exists public.booking_disputes (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  opened_by uuid not null references auth.users (id),
  category text not null check (length(trim(category)) between 2 and 80),
  description text not null check (length(trim(description)) between 10 and 5000),
  status text not null default 'open'
    check (status in ('open', 'under_review', 'resolved')),
  admin_resolution text not null default '',
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users (id) on delete cascade,
  requester_name text not null check (length(trim(requester_name)) between 1 and 160),
  requester_email text not null check (length(trim(requester_email)) between 3 and 320),
  subject text not null check (length(trim(subject)) between 3 and 160),
  message text not null check (length(trim(message)) between 10 and 5000),
  status text not null default 'open'
    check (status in ('open', 'in_progress', 'resolved')),
  priority text not null default 'normal'
    check (priority in ('normal', 'high', 'urgent')),
  admin_note text not null default '',
  assigned_to uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.regional_ambassadors (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  county text not null check (length(trim(county)) between 1 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users (id)
);

create table if not exists public.ambassador_referrals (
  host_id uuid primary key references public.profiles (id) on delete cascade,
  ambassador_id uuid not null references public.regional_ambassadors (profile_id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users (id),
  check (host_id <> ambassador_id)
);

create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid not null references auth.users (id),
  action text not null,
  entity_type text not null,
  entity_id text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists listing_inspections_listing_idx
  on public.listing_inspections (listing_id, created_at desc);
create index if not exists booking_disputes_status_idx
  on public.booking_disputes (status, created_at desc);
create index if not exists support_tickets_status_idx
  on public.support_tickets (status, priority, created_at desc);
create index if not exists ambassador_referrals_ambassador_idx
  on public.ambassador_referrals (ambassador_id, created_at desc);
create index if not exists admin_audit_log_entity_idx
  on public.admin_audit_log (entity_type, entity_id, created_at desc);

drop trigger if exists booking_disputes_set_updated_at on public.booking_disputes;
create trigger booking_disputes_set_updated_at
  before update on public.booking_disputes
  for each row execute function public.set_updated_at();

drop trigger if exists support_tickets_set_updated_at on public.support_tickets;
create trigger support_tickets_set_updated_at
  before update on public.support_tickets
  for each row execute function public.set_updated_at();

alter table public.platform_admins enable row level security;
alter table public.listing_inspections enable row level security;
alter table public.booking_disputes enable row level security;
alter table public.support_tickets enable row level security;
alter table public.regional_ambassadors enable row level security;
alter table public.ambassador_referrals enable row level security;
alter table public.admin_audit_log enable row level security;

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.platform_admins as admins
    join public.profiles as admin_profiles on admin_profiles.id = admins.user_id
    where admins.user_id = (select auth.uid())
      and admin_profiles.account_status = 'active'
  );
$$;

revoke all on function public.is_platform_admin() from public, anon, authenticated;
grant execute on function public.is_platform_admin() to authenticated;

drop policy if exists "Users and platform admins can read profiles" on public.profiles;
create policy "Users and platform admins can read profiles"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()) or (select public.is_platform_admin()));

drop policy if exists "Platform admins can read all listings" on public.listings;
create policy "Platform admins can read all listings"
  on public.listings for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "Platform admins can read all bookings" on public.bookings;
create policy "Platform admins can read all bookings"
  on public.bookings for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "Platform admins can manage inspection evidence" on public.listing_inspections;
create policy "Platform admins can manage inspection evidence"
  on public.listing_inspections for all
  to authenticated
  using ((select public.is_platform_admin()))
  with check ((select public.is_platform_admin()));

drop policy if exists "Platform admins can read disputes" on public.booking_disputes;
create policy "Platform admins can read disputes"
  on public.booking_disputes for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "Platform admins can read tickets" on public.support_tickets;
create policy "Platform admins can read tickets"
  on public.support_tickets for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "Active users can open support tickets" on public.support_tickets;
create policy "Active users can open support tickets"
  on public.support_tickets for insert
  to authenticated
  with check (
    requester_id = (select auth.uid())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.account_status = 'active'
    )
  );

drop policy if exists "Platform admins can read regional ambassadors" on public.regional_ambassadors;
create policy "Platform admins can read regional ambassadors"
  on public.regional_ambassadors for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "Platform admins can read ambassador referrals" on public.ambassador_referrals;
create policy "Platform admins can read ambassador referrals"
  on public.ambassador_referrals for select
  to authenticated
  using ((select public.is_platform_admin()));

drop policy if exists "Platform admins can read audit history" on public.admin_audit_log;
create policy "Platform admins can read audit history"
  on public.admin_audit_log for select
  to authenticated
  using ((select public.is_platform_admin()));

revoke all on public.platform_admins, public.listing_inspections,
  public.booking_disputes, public.support_tickets, public.regional_ambassadors,
  public.ambassador_referrals, public.admin_audit_log
  from anon, authenticated;
grant select, insert, delete on public.listing_inspections to authenticated;
grant select on public.booking_disputes to authenticated;
grant select on public.support_tickets to authenticated;
grant insert (requester_id, requester_name, requester_email, subject, message)
  on public.support_tickets to authenticated;
grant select on public.regional_ambassadors, public.ambassador_referrals,
  public.admin_audit_log to authenticated;

create or replace function public.admin_review_listing(
  p_listing_id uuid,
  p_status text,
  p_is_verified boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_host_status text;
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  if p_status not in ('published', 'rejected', 'archived') then
    raise exception 'Listing review status must be published, rejected, or archived';
  end if;
  if p_status <> 'published' and p_is_verified then
    raise exception 'Only published listings can be verified';
  end if;
  if p_status = 'published' then
    select profiles.account_status into v_host_status
    from public.listings
    join public.profiles on profiles.id = listings.host_id
    where listings.id = p_listing_id;
    if not found then
      raise exception 'Listing not found';
    end if;
    if v_host_status <> 'active' then
      raise exception 'Restore the host account before republishing this property';
    end if;
  end if;

  update public.listings
  set status = p_status,
      is_verified = p_is_verified,
      verified_at = case when p_is_verified then now() else null end
  where id = p_listing_id;
  if not found then
    raise exception 'Listing not found';
  end if;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'review_listing', 'listing', p_listing_id::text,
    jsonb_build_object('status', p_status, 'is_verified', p_is_verified)
  );
end;
$$;

create or replace function public.admin_set_account_status(
  p_user_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_archived_listings integer := 0;
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(894215001::bigint);
  if not (select public.is_platform_admin()) then
    raise exception 'Active platform administrator access required';
  end if;
  if p_status not in ('active', 'suspended') then
    raise exception 'Account status must be active or suspended';
  end if;
  if p_user_id = (select auth.uid()) and p_status = 'suspended' then
    raise exception 'You cannot suspend your own administrator account';
  end if;
  if p_status = 'suspended'
    and exists (select 1 from public.platform_admins where user_id = p_user_id)
    and not exists (
      select 1
      from public.platform_admins as admins
      join public.profiles as admin_profiles on admin_profiles.id = admins.user_id
      where admin_profiles.account_status = 'active'
        and admins.user_id <> p_user_id
    ) then
    raise exception 'Cannot suspend the last active administrator';
  end if;

  update public.profiles set account_status = p_status where id = p_user_id;
  if not found then
    raise exception 'User profile not found';
  end if;
  if p_status = 'suspended' then
    update public.listings
    set status = 'archived',
        is_verified = false,
        verified_at = null
    where host_id = p_user_id and status = 'published';
    get diagnostics v_archived_listings = row_count;
  end if;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'set_account_status', 'profile', p_user_id::text,
    jsonb_build_object('status', p_status, 'archived_listings', v_archived_listings)
  );
end;
$$;

create or replace function public.admin_create_booking_dispute(
  p_booking_id uuid,
  p_category text,
  p_description text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dispute_id uuid;
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  if not exists (select 1 from public.bookings where id = p_booking_id) then
    raise exception 'Booking not found';
  end if;

  insert into public.booking_disputes (booking_id, opened_by, category, description)
  values (p_booking_id, (select auth.uid()), trim(p_category), trim(p_description))
  returning id into v_dispute_id;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'create_dispute', 'booking_dispute', v_dispute_id::text,
    jsonb_build_object('booking_id', p_booking_id, 'category', trim(p_category))
  );
  return v_dispute_id;
end;
$$;

create or replace function public.admin_update_booking_dispute(
  p_dispute_id uuid,
  p_status text,
  p_resolution text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  if p_status not in ('open', 'under_review', 'resolved') then
    raise exception 'Invalid dispute status';
  end if;
  if p_status = 'resolved' and length(trim(p_resolution)) < 3 then
    raise exception 'Add a resolution note before resolving a dispute';
  end if;

  update public.booking_disputes
  set status = p_status,
      admin_resolution = trim(p_resolution),
      resolved_at = case when p_status = 'resolved' then coalesce(resolved_at, now()) else null end,
      resolved_by = case when p_status = 'resolved' then (select auth.uid()) else null end
  where id = p_dispute_id;
  if not found then
    raise exception 'Dispute not found';
  end if;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'update_dispute', 'booking_dispute', p_dispute_id::text,
    jsonb_build_object('status', p_status)
  );
end;
$$;

create or replace function public.admin_update_support_ticket(
  p_ticket_id uuid,
  p_status text,
  p_priority text,
  p_admin_note text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  if p_status not in ('open', 'in_progress', 'resolved') then
    raise exception 'Invalid support ticket status';
  end if;
  if p_priority not in ('normal', 'high', 'urgent') then
    raise exception 'Invalid support ticket priority';
  end if;

  update public.support_tickets
  set status = p_status, priority = p_priority, admin_note = trim(p_admin_note)
  where id = p_ticket_id;
  if not found then
    raise exception 'Support ticket not found';
  end if;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'update_support_ticket', 'support_ticket', p_ticket_id::text,
    jsonb_build_object('status', p_status, 'priority', p_priority)
  );
end;
$$;

create or replace function public.admin_set_regional_ambassador(
  p_profile_id uuid,
  p_county text,
  p_active boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  if p_active and length(trim(p_county)) = 0 then
    raise exception 'Enter the ambassador county';
  end if;
  if p_active then
    insert into public.regional_ambassadors (profile_id, county, active, created_by)
    values (p_profile_id, trim(p_county), true, (select auth.uid()))
    on conflict (profile_id) do update
      set county = excluded.county, active = true;
  else
    update public.regional_ambassadors set active = false where profile_id = p_profile_id;
    if not found then
      raise exception 'Regional ambassador not found';
    end if;
  end if;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'set_regional_ambassador', 'profile', p_profile_id::text,
    jsonb_build_object('county', trim(p_county), 'active', p_active)
  );
end;
$$;

create or replace function public.admin_assign_ambassador_host(
  p_ambassador_id uuid,
  p_host_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  if not exists (
    select 1 from public.regional_ambassadors
    where profile_id = p_ambassador_id and active
  ) then
    raise exception 'Active regional ambassador not found';
  end if;
  if not exists (
    select 1 from public.profiles
    where id = p_host_id and account_type = 'host'
  ) then
    raise exception 'Host profile not found';
  end if;

  insert into public.ambassador_referrals (host_id, ambassador_id, created_by)
  values (p_host_id, p_ambassador_id, (select auth.uid()))
  on conflict (host_id) do update
    set ambassador_id = excluded.ambassador_id;

  insert into public.admin_audit_log (admin_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()), 'assign_ambassador_host', 'profile', p_host_id::text,
    jsonb_build_object('ambassador_id', p_ambassador_id)
  );
end;
$$;

create or replace function public.admin_get_ambassador_metrics()
returns table (
  ambassador_id uuid,
  first_name text,
  last_name text,
  county text,
  active boolean,
  referred_hosts bigint,
  published_listings bigint,
  booking_requests bigint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.is_platform_admin()) then
    raise exception 'Platform administrator access required';
  end if;
  return query
    select ambassadors.profile_id, profiles.first_name, profiles.last_name,
      ambassadors.county, ambassadors.active,
      count(distinct referrals.host_id),
      count(distinct listings.id) filter (where listings.status = 'published'),
      count(distinct bookings.id)
    from public.regional_ambassadors as ambassadors
    join public.profiles on profiles.id = ambassadors.profile_id
    left join public.ambassador_referrals as referrals
      on referrals.ambassador_id = ambassadors.profile_id
    left join public.listings on listings.host_id = referrals.host_id
    left join public.bookings on bookings.listing_id = listings.id
    group by ambassadors.profile_id, profiles.first_name, profiles.last_name,
      ambassadors.county, ambassadors.active
    order by profiles.last_name, profiles.first_name;
end;
$$;

revoke all on function public.admin_review_listing(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_review_listing(uuid, text, boolean) to authenticated;
revoke all on function public.admin_set_account_status(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_account_status(uuid, text) to authenticated;
revoke all on function public.admin_create_booking_dispute(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_create_booking_dispute(uuid, text, text) to authenticated;
revoke all on function public.admin_update_booking_dispute(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_update_booking_dispute(uuid, text, text) to authenticated;
revoke all on function public.admin_update_support_ticket(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.admin_update_support_ticket(uuid, text, text, text) to authenticated;
revoke all on function public.admin_set_regional_ambassador(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_set_regional_ambassador(uuid, text, boolean) to authenticated;
revoke all on function public.admin_assign_ambassador_host(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_assign_ambassador_host(uuid, uuid) to authenticated;
revoke all on function public.admin_get_ambassador_metrics() from public, anon, authenticated;
grant execute on function public.admin_get_ambassador_metrics() to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'inspection-evidence', 'inspection-evidence', false, 104857600,
  array['video/mp4', 'video/quicktime', 'video/webm']
)
on conflict (id) do update
set public = false,
    file_size_limit = 104857600,
    allowed_mime_types = array['video/mp4', 'video/quicktime', 'video/webm'];

drop policy if exists "Platform admins manage inspection videos" on storage.objects;
create policy "Platform admins manage inspection videos"
  on storage.objects for all
  to authenticated
  using (
    bucket_id = 'inspection-evidence'
    and (select public.is_platform_admin())
  )
  with check (
    bucket_id = 'inspection-evidence'
    and (select public.is_platform_admin())
  );


create table if not exists public.inquiries (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  guest_id uuid not null references public.profiles(id) on delete cascade,
  guest_name text not null check (length(trim(guest_name)) between 1 and 160),
  guest_email text not null check (length(trim(guest_email)) between 3 and 320),
  guest_phone text not null default '',
  property_type text not null check (property_type in ('apartment','house','villa','cottage','studio','other')),
  rooms_needed smallint not null check (rooms_needed between 1 and 30),
  guest_count smallint not null check (guest_count between 1 and 100),
  check_in date not null,
  check_out date not null,
  message text not null check (length(trim(message)) between 1 and 3000),
  status text not null default 'new' check (status in ('new','responded','closed')),
  created_at timestamptz not null default now(),
  check (check_out > check_in)
);

create index if not exists inquiries_guest_created_idx
  on public.inquiries (guest_id, created_at desc);
create index if not exists inquiries_listing_created_idx
  on public.inquiries (listing_id, created_at desc);

alter table public.inquiries enable row level security;
drop policy if exists "Guests can send inquiries for published listings" on public.inquiries;
create policy "Guests can send inquiries for published listings"
  on public.inquiries for insert
  to authenticated
  with check (
    guest_id = (select auth.uid())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.account_type = 'guest'
        and profiles.account_status = 'active'
    )
    and exists (
      select 1 from public.listings
      where listings.id = inquiries.listing_id
        and listings.status = 'published'
    )
  );

drop policy if exists "Guests and hosts can read their inquiries" on public.inquiries;
create policy "Guests and hosts can read their inquiries"
  on public.inquiries for select
  to authenticated
  using (
    guest_id = (select auth.uid())
    or exists (
      select 1 from public.listings
      where listings.id = inquiries.listing_id
        and listings.host_id = (select auth.uid())
    )
  );

revoke all on public.inquiries from anon, authenticated;
grant select, insert on public.inquiries to authenticated;


drop policy if exists "Users can create their own profile" on public.profiles;
create policy "Users can create their own profile"
  on public.profiles for insert
  to authenticated
  with check (id = (select auth.uid()));
grant insert on public.profiles to authenticated;
