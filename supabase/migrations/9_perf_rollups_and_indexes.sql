-- Phase 2 performance rollups and indexes.
-- 1. Incremental daily traffic rollups (replaces full-table LAG() scan on every /api/traffic/daily request).
-- 2. Approximate pg_class.reltuples history counts for capacity guard (avoids 5 full-table COUNT(*) scans).
-- 3. Single-pass ping history query for multiple tasks.
-- 4. Descending composite indexes for hot time-series lookups & aligned website_checks cleanup ordering.
set local search_path = public;

create table if not exists public.daily_traffic_rollups (
  client text not null references public.clients(uuid) on delete cascade,
  day date not null,
  up_bytes bigint not null default 0,
  down_bytes bigint not null default 0,
  last_time timestamptz not null,
  last_total_up bigint not null default 0,
  last_total_down bigint not null default 0,
  primary key (client, day)
);

create index if not exists idx_daily_traffic_rollups_day on public.daily_traffic_rollups(day);

create table if not exists public.client_traffic_state (
  client text primary key references public.clients(uuid) on delete cascade,
  last_time timestamptz not null,
  last_total_up bigint not null default 0,
  last_total_down bigint not null default 0
);

alter table public.daily_traffic_rollups enable row level security;
alter table public.daily_traffic_rollups force row level security;
alter table public.client_traffic_state enable row level security;
alter table public.client_traffic_state force row level security;

revoke all on public.daily_traffic_rollups from public, anon, authenticated;
revoke all on public.client_traffic_state from public, anon, authenticated;
grant all on public.daily_traffic_rollups to service_role;
grant all on public.client_traffic_state to service_role;

do $$
begin
  if to_regrole('cf_monitor_app') is not null then
    grant select, insert, update, delete on table public.daily_traffic_rollups to cf_monitor_app;
    grant select, insert, update, delete on table public.client_traffic_state to cf_monitor_app;
    drop policy if exists cf_monitor_app_all on public.daily_traffic_rollups;
    create policy cf_monitor_app_all on public.daily_traffic_rollups
      for all to cf_monitor_app using (true) with check (true);
    drop policy if exists cf_monitor_app_all on public.client_traffic_state;
    create policy cf_monitor_app_all on public.client_traffic_state
      for all to cf_monitor_app using (true) with check (true);
  end if;
end $$;

create or replace function public.cfm_apply_daily_traffic_records(input_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  rec record;
  prev_state client_traffic_state%rowtype;
  delta_up bigint;
  delta_down bigint;
  day_key date;
begin
  if input_rows is null or jsonb_typeof(input_rows) <> 'array' or jsonb_array_length(input_rows) = 0 then
    return;
  end if;

  for rec in
    select
      item->>'client' as client,
      (item->>'time')::timestamptz as rec_time,
      greatest(coalesce((item->>'net_total_up')::double precision, 0), 0)::bigint as total_up,
      greatest(coalesce((item->>'net_total_down')::double precision, 0), 0)::bigint as total_down
    from jsonb_array_elements(input_rows) item
    join public.clients c on c.uuid = item->>'client'
    where item->>'client' is not null
      and (item->>'time') is not null
    order by item->>'client' asc, (item->>'time')::timestamptz asc
  loop
    select * into prev_state
    from client_traffic_state
    where client = rec.client
    for update;

    if not found then
      insert into client_traffic_state (client, last_time, last_total_up, last_total_down)
      values (rec.client, rec.rec_time, rec.total_up, rec.total_down)
      on conflict (client) do nothing;
      continue;
    end if;

    if rec.rec_time <= prev_state.last_time then
      continue;
    end if;

    delta_up := case
      when rec.total_up >= prev_state.last_total_up then rec.total_up - prev_state.last_total_up
      else rec.total_up
    end;
    delta_down := case
      when rec.total_down >= prev_state.last_total_down then rec.total_down - prev_state.last_total_down
      else rec.total_down
    end;
    day_key := (timezone('Asia/Shanghai', rec.rec_time))::date;

    insert into daily_traffic_rollups (client, day, up_bytes, down_bytes, last_time, last_total_up, last_total_down)
    values (rec.client, day_key, delta_up, delta_down, rec.rec_time, rec.total_up, rec.total_down)
    on conflict (client, day) do update set
      up_bytes = daily_traffic_rollups.up_bytes + excluded.up_bytes,
      down_bytes = daily_traffic_rollups.down_bytes + excluded.down_bytes,
      last_time = greatest(daily_traffic_rollups.last_time, excluded.last_time),
      last_total_up = case when excluded.last_time >= daily_traffic_rollups.last_time then excluded.last_total_up else daily_traffic_rollups.last_total_up end,
      last_total_down = case when excluded.last_time >= daily_traffic_rollups.last_time then excluded.last_total_down else daily_traffic_rollups.last_total_down end;

    update client_traffic_state
    set last_time = rec.rec_time,
        last_total_up = rec.total_up,
        last_total_down = rec.total_down
    where client = rec.client;
  end loop;
end;
$$;

revoke all on function public.cfm_apply_daily_traffic_records(jsonb) from public, anon, authenticated;
grant execute on function public.cfm_apply_daily_traffic_records(jsonb) to service_role;

-- One-time idempotent backfill from existing records (only when state table is empty).
do $$
begin
  if not exists (select 1 from public.client_traffic_state limit 1)
     and exists (select 1 from public.records limit 1) then
    with sequenced as (
      select
        r.client,
        r.time,
        r.net_total_up,
        r.net_total_down,
        lag(r.net_total_up) over (partition by r.client order by r.time asc, r.id asc) as prev_up,
        lag(r.net_total_down) over (partition by r.client order by r.time asc, r.id asc) as prev_down
      from public.records r
      join public.clients c on c.uuid = r.client
    ),
    deltas as (
      select
        client,
        (timezone('Asia/Shanghai', time))::date as day,
        time,
        net_total_up,
        net_total_down,
        case
          when prev_up is null then 0
          when net_total_up >= prev_up then net_total_up - prev_up
          else net_total_up
        end as up_delta,
        case
          when prev_down is null then 0
          when net_total_down >= prev_down then net_total_down - prev_down
          else net_total_down
        end as down_delta
      from sequenced
    ),
    aggregated as (
      select
        client,
        day,
        sum(up_delta)::bigint as up_bytes,
        sum(down_delta)::bigint as down_bytes,
        max(time) as last_time,
        (array_agg(net_total_up order by time desc))[1]::bigint as last_total_up,
        (array_agg(net_total_down order by time desc))[1]::bigint as last_total_down
      from deltas
      group by client, day
    )
    insert into public.daily_traffic_rollups (client, day, up_bytes, down_bytes, last_time, last_total_up, last_total_down)
    select client, day, up_bytes, down_bytes, last_time, last_total_up, last_total_down
    from aggregated
    on conflict (client, day) do nothing;

    insert into public.client_traffic_state (client, last_time, last_total_up, last_total_down)
    select
      c.uuid,
      recent.time,
      recent.net_total_up,
      recent.net_total_down
    from public.clients c
    cross join lateral (
      select r.time, r.net_total_up, r.net_total_down
      from public.records r
      where r.client = c.uuid
      order by r.time desc, r.id desc
      limit 1
    ) recent
    on conflict (client) do nothing;
  end if;
end $$;

-- Update insert RPCs to incrementally maintain rollups.
create or replace function public.cfm_insert_monitor_record(input_record jsonb)
returns void
language plpgsql
set search_path = public
as $$
begin
  if input_record is null or jsonb_typeof(input_record) <> 'object' then
    return;
  end if;

  if input_record->>'client' is null or (input_record->>'time') is null then
    return;
  end if;

  if not exists (select 1 from public.clients c where c.uuid = input_record->>'client') then
    return;
  end if;

  insert into records (
    client, time, cpu, gpu, ram, ram_total, swap, swap_total, load, temp,
    disk, disk_total, net_in, net_out, net_total_up, net_total_down,
    process_count, connections, connections_udp, uptime
  ) values (
    input_record->>'client',
    (input_record->>'time')::timestamptz,
    coalesce((input_record->>'cpu')::double precision, 0),
    coalesce((input_record->>'gpu')::double precision, 0),
    coalesce((input_record->>'ram')::double precision, 0),
    coalesce((input_record->>'ram_total')::double precision, 0),
    coalesce((input_record->>'swap')::double precision, 0),
    coalesce((input_record->>'swap_total')::double precision, 0),
    coalesce((input_record->>'load')::double precision, 0),
    coalesce((input_record->>'temp')::double precision, 0),
    coalesce((input_record->>'disk')::double precision, 0),
    coalesce((input_record->>'disk_total')::double precision, 0),
    coalesce((input_record->>'net_in')::double precision, 0),
    coalesce((input_record->>'net_out')::double precision, 0),
    coalesce((input_record->>'net_total_up')::double precision, 0),
    coalesce((input_record->>'net_total_down')::double precision, 0),
    coalesce((input_record->>'process_count')::integer, 0),
    coalesce((input_record->>'connections')::integer, 0),
    coalesce((input_record->>'connections_udp')::integer, 0),
    coalesce((input_record->>'uptime')::double precision, 0)
  );

  perform public.cfm_apply_daily_traffic_records(jsonb_build_array(input_record));
end;
$$;

create or replace function public.cfm_insert_monitor_records(input_records jsonb)
returns integer
language plpgsql
set search_path = public
as $$
declare
  inserted_count integer;
begin
  if input_records is null or jsonb_typeof(input_records) <> 'array' or jsonb_array_length(input_records) = 0 then
    return 0;
  end if;

  insert into records (
    client, time, cpu, gpu, ram, ram_total, swap, swap_total, load, temp,
    disk, disk_total, net_in, net_out, net_total_up, net_total_down,
    process_count, connections, connections_udp, uptime
  )
  select
    item->>'client',
    (item->>'time')::timestamptz,
    coalesce((item->>'cpu')::double precision, 0),
    coalesce((item->>'gpu')::double precision, 0),
    coalesce((item->>'ram')::double precision, 0),
    coalesce((item->>'ram_total')::double precision, 0),
    coalesce((item->>'swap')::double precision, 0),
    coalesce((item->>'swap_total')::double precision, 0),
    coalesce((item->>'load')::double precision, 0),
    coalesce((item->>'temp')::double precision, 0),
    coalesce((item->>'disk')::double precision, 0),
    coalesce((item->>'disk_total')::double precision, 0),
    coalesce((item->>'net_in')::double precision, 0),
    coalesce((item->>'net_out')::double precision, 0),
    coalesce((item->>'net_total_up')::double precision, 0),
    coalesce((item->>'net_total_down')::double precision, 0),
    coalesce((item->>'process_count')::integer, 0),
    coalesce((item->>'connections')::integer, 0),
    coalesce((item->>'connections_udp')::integer, 0),
    coalesce((item->>'uptime')::double precision, 0)
  from jsonb_array_elements(input_records) item
  join public.clients c on c.uuid = item->>'client'
  where item->>'client' is not null
    and (item->>'time')::timestamptz is not null;

  get diagnostics inserted_count = row_count;
  perform public.cfm_apply_daily_traffic_records(input_records);
  return inserted_count;
end;
$$;

-- O(clients * days) daily traffic read from rollups.
create or replace function public.cfm_daily_traffic(input_days integer default 7)
returns jsonb
language sql
stable
set search_path = public
as $$
  with params as (
    select
      least(greatest(coalesce(input_days, 7), 1), 30)::integer as days,
      (timezone('Asia/Shanghai', now()))::date as today
  )
  select jsonb_build_object(
    'series', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'client', d.client,
          'day', d.day,
          'up', d.up_bytes,
          'down', d.down_bytes
        )
        order by d.client, d.day
      )
      from daily_traffic_rollups d
      cross join params p
      where d.day between p.today - (p.days - 1) and p.today
    ), '[]'::jsonb),
    'latest', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'client', s.client,
          'time', s.last_time,
          'net_total_up', s.last_total_up,
          'net_total_down', s.last_total_down
        )
        order by s.client
      )
      from client_traffic_state s
    ), '[]'::jsonb)
  );
$$;

-- Keep rollups consistent on clear/delete maintenance.
create or replace function public.cfm_clear_all_records()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  deleted_records integer := 0;
  deleted_gpu_records integer := 0;
  deleted_gpu_snapshots integer := 0;
  deleted_ping_records integer := 0;
  deleted_ping_snapshots integer := 0;
begin
  with deleted as (delete from records returning 1)
  select count(*)::integer into deleted_records from deleted;

  with deleted as (delete from gpu_records returning 1)
  select count(*)::integer into deleted_gpu_records from deleted;

  with deleted as (delete from gpu_snapshots returning 1)
  select count(*)::integer into deleted_gpu_snapshots from deleted;

  with deleted as (delete from ping_records returning 1)
  select count(*)::integer into deleted_ping_records from deleted;

  with deleted as (delete from ping_snapshots returning 1)
  select count(*)::integer into deleted_ping_snapshots from deleted;

  delete from daily_traffic_rollups;
  delete from client_traffic_state;

  return jsonb_build_object(
    'deleted', jsonb_build_object(
      'records', deleted_records,
      'gpu_records', deleted_gpu_records,
      'gpu_snapshots', deleted_gpu_snapshots,
      'ping_records', deleted_ping_records,
      'ping_snapshots', deleted_ping_snapshots
    ),
    'remaining', jsonb_build_object(
      'records', 0,
      'gpu_records', 0,
      'gpu_snapshots', 0,
      'ping_records', 0,
      'ping_snapshots', 0
    ),
    'has_more', false
  );
end;
$$;

create or replace function public.cfm_clear_client_records(input_client text)
returns void
language sql
set search_path = public
as $$
  delete from records where client = input_client;
  delete from gpu_records where client = input_client;
  delete from gpu_snapshots where client = input_client;
  delete from ping_records where client = input_client;
  delete from ping_snapshots where client = input_client;
  delete from daily_traffic_rollups where client = input_client;
  delete from client_traffic_state where client = input_client;
$$;

create or replace function public.cfm_delete_old_records(input_before_time text, input_max_batches integer default 200)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  delete_limit integer := least(greatest(coalesce(input_max_batches, 200), 1), 1000) * 100;
  records_deleted integer;
  gpu_records_deleted integer;
  gpu_snapshots_deleted integer;
begin
  with doomed as (
    select id from records where time < input_before_time::timestamptz order by time, id limit delete_limit
  ), deleted as (
    delete from records where id in (select id from doomed) returning 1
  )
  select count(*)::integer into records_deleted from deleted;

  with doomed as (
    select id from gpu_records where time < input_before_time::timestamptz order by time, id limit delete_limit
  ), deleted as (
    delete from gpu_records where id in (select id from doomed) returning 1
  )
  select count(*)::integer into gpu_records_deleted from deleted;

  with doomed as (
    select id from gpu_snapshots where time < input_before_time::timestamptz order by time, id limit delete_limit
  ), deleted as (
    delete from gpu_snapshots where id in (select id from doomed) returning 1
  )
  select count(*)::integer into gpu_snapshots_deleted from deleted;

  delete from daily_traffic_rollups
  where day < ((timezone('Asia/Shanghai', now()))::date - 35);

  return jsonb_build_object(
    'records', records_deleted,
    'gpu_records', gpu_records_deleted,
    'gpu_snapshots', gpu_snapshots_deleted
  );
end;
$$;

-- Fast approximate row counts from pg_class for the hot-path capacity guard.
create or replace function public.cfm_history_storage_counts()
returns jsonb
language sql
stable
set search_path = public
as $$
  with stats as (
    select
      c.relname,
      greatest(c.reltuples, 0)::bigint as est_rows
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('records', 'gpu_records', 'gpu_snapshots', 'ping_records', 'ping_snapshots')
  )
  select jsonb_build_object(
    'records', coalesce((select est_rows from stats where relname = 'records'), 0),
    'gpu_records', coalesce((select est_rows from stats where relname = 'gpu_records'), 0),
    'gpu_snapshots', coalesce((select est_rows from stats where relname = 'gpu_snapshots'), 0),
    'ping_records', coalesce((select est_rows from stats where relname = 'ping_records'), 0),
    'ping_snapshots', coalesce((select est_rows from stats where relname = 'ping_snapshots'), 0)
  );
$$;

-- Single-pass batch ping history query across multiple tasks.
create or replace function public.cfm_ping_records_for_tasks(
  input_client text,
  input_task_ids jsonb,
  input_limit integer default 120,
  input_cursor text default null
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with params as (
    select least(greatest(coalesce(input_limit, 120), 1), 1000)::integer as safe_limit
  ),
  requested as (
    select distinct value::integer as task_id
    from jsonb_array_elements_text(
      case when jsonb_typeof(input_task_ids) = 'array' then input_task_ids else '[]'::jsonb end
    ) as value
    where value ~ '^[0-9]+$' and value::integer > 0
  ),
  expanded as (
    select
      ps.id,
      ps.client,
      r.task_id,
      ps.time,
      (ps.values_json ->> r.task_id::text)::integer as value,
      row_number() over (partition by r.task_id order by ps.time desc, ps.id desc) as rn
    from ping_snapshots ps
    cross join requested r
    where ps.client = input_client
      and (input_cursor is null or ps.time < input_cursor::timestamptz)
      and ps.values_json ? r.task_id::text
  ),
  limited as (
    select id, client, task_id, time, value
    from expanded
    cross join params p
    where rn <= p.safe_limit
  )
  select coalesce(
    jsonb_object_agg(
      r.task_id::text,
      coalesce((
        select jsonb_agg(to_jsonb(l) order by l.time asc)
        from limited l
        where l.task_id = r.task_id
      ), '[]'::jsonb)
    ),
    '{}'::jsonb
  )
  from requested r;
$$;

-- Align delete order with idx_website_checks_checked_at.
create or replace function public.cfm_delete_old_website_checks(input_before_time text, input_max_batches integer default 200)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  delete_limit integer := least(greatest(coalesce(input_max_batches, 200), 1), 1000) * 100;
  website_checks_deleted integer;
begin
  with doomed as (
    select id from website_checks
    where checked_at < input_before_time::timestamptz
    order by checked_at, id
    limit delete_limit
  ), deleted as (
    delete from website_checks where id in (select id from doomed) returning 1
  )
  select count(*)::integer into website_checks_deleted from deleted;

  return jsonb_build_object('website_checks', website_checks_deleted);
end;
$$;

-- Descending composite indexes for hot time-series lookups.
create index if not exists idx_records_client_time_desc on public.records(client, time desc, id desc);
create index if not exists idx_ping_snapshots_client_time_desc on public.ping_snapshots(client, time desc);

revoke all on function public.cfm_insert_monitor_record(jsonb) from public, anon, authenticated;
revoke all on function public.cfm_insert_monitor_records(jsonb) from public, anon, authenticated;
revoke all on function public.cfm_daily_traffic(integer) from public, anon, authenticated;
revoke all on function public.cfm_clear_all_records() from public, anon, authenticated;
revoke all on function public.cfm_clear_client_records(text) from public, anon, authenticated;
revoke all on function public.cfm_delete_old_records(text, integer) from public, anon, authenticated;
revoke all on function public.cfm_history_storage_counts() from public, anon, authenticated;
revoke all on function public.cfm_ping_records_for_tasks(text, jsonb, integer, text) from public, anon, authenticated;
revoke all on function public.cfm_delete_old_website_checks(text, integer) from public, anon, authenticated;

grant execute on function public.cfm_insert_monitor_record(jsonb) to service_role;
grant execute on function public.cfm_insert_monitor_records(jsonb) to service_role;
grant execute on function public.cfm_daily_traffic(integer) to service_role;
grant execute on function public.cfm_clear_all_records() to service_role;
grant execute on function public.cfm_clear_client_records(text) to service_role;
grant execute on function public.cfm_delete_old_records(text, integer) to service_role;
grant execute on function public.cfm_history_storage_counts() to service_role;
grant execute on function public.cfm_ping_records_for_tasks(text, jsonb, integer, text) to service_role;
grant execute on function public.cfm_delete_old_website_checks(text, integer) to service_role;

insert into settings (key, value)
values ('schema_bootstrap_version', 'postgres-2026-12-31-perf-phase2-v2')
on conflict (key) do update set value = excluded.value;

analyze public.records;
analyze public.ping_snapshots;
analyze public.gpu_snapshots;
analyze public.daily_traffic_rollups;
analyze public.client_traffic_state;

notify pgrst, 'reload schema';
