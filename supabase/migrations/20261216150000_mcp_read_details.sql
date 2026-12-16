-- Optional "details" for MCP reads: location, the start of the memo, starred and done.
-- It is off unless the board owner ticks it on the approval screen, per connected app.
-- Existing connections and grants keep returning only title, date and time.
alter table app.mcp_read_grants add column details boolean not null default false;
alter table app.mcp_oauth_codes add column details boolean not null default false;
alter table app.mcp_oauth_links add column details boolean not null default false;

create or replace function app.dday_mcp_list_events_unchecked(p_key text, p_from date, p_to date, p_source text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_board uuid;
  v_details boolean;
  v_first timestamptz;
  v_end timestamptz;
  v_result jsonb;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' then
    raise exception 'read_grant_invalid' using errcode = '42501';
  end if;
  select g.board_id, g.details into v_board, v_details from app.mcp_read_grants g
   where g.key_hash = pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8'));
  if v_board is null then
    raise exception 'read_grant_invalid' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
    or p_to <= p_from or p_to - p_from > 31
    or p_source is null or p_source not in ('all', 'manual', 'canvas') then
    raise exception 'invalid_range_or_source' using errcode = '22023';
  end if;
  v_first := p_from::timestamp at time zone 'Asia/Seoul';
  v_end := p_to::timestamp at time zone 'Asia/Seoul';

  with sample as (
    select t.id, t.title, t.kind, t.source, t.due, t.end_at, t.all_day, t.location, t.memo, t.starred, t.done
      from app.tasks t
      where t.board_id = v_board and not t.hidden
        and t.due >= v_first and t.due < v_end
        and (p_source = 'all' or t.source = p_source)
      order by t.due, t.id limit 101
  ), ordered as (
    select *, row_number() over (order by due, id) as position from sample
  )
  select jsonb_build_object(
    'timezone', 'Asia/Seoul',
    'truncated', count(*) > 100,
    'events', coalesce(jsonb_agg(
      jsonb_build_object(
        'title', title, 'kind', kind, 'source', source,
        'date', (due at time zone 'Asia/Seoul')::date,
        'start_or_due_at', case when not all_day then to_char(due at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end,
        'end_at', case when not all_day then to_char(end_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end,
        'all_day', all_day
      ) || case when v_details then jsonb_build_object(
        'location', location,
        'memo', pg_catalog.left(memo, 500),
        'memo_truncated', coalesce(pg_catalog.length(memo), 0) > 500,
        'starred', starred,
        'done', done
      ) else '{}'::jsonb end
      order by position) filter (where position <= 100), '[]'::jsonb)
  ) into v_result from ordered;
  return v_result;
end
$$;

create or replace function public.dday_mcp_oauth(p_server text, p_op text, p jsonb)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  b uuid;
  a bytea;
  r bytea;
  v_details boolean := false;
  auth_code app.mcp_oauth_codes%rowtype;
  old_link app.mcp_oauth_links%rowtype;
begin
  if p is null or jsonb_typeof(p) <> 'object' or coalesce(p_server, '') !~ '^[0-9a-f]{64}$' or not exists (
    select 1 from app.mcp_oauth_server
     where server_hash = pg_catalog.sha256(pg_catalog.convert_to(p_server, 'UTF8'))
  ) then return false; end if;

  if p_op in ('approve', 'revoke') then
    if length(coalesce(p->>'board_code', '')) > 80 then return false; end if;
    select id into b from app.boards where code_hash = app.hash_code(p->>'board_code');
    if b is null then return false; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(b::text, 0));
    if p_op = 'revoke' then
      delete from app.mcp_read_grants
       where key_hash in (select access_hash from app.mcp_oauth_links where board_id = b);
      delete from app.mcp_oauth_links where board_id = b;
      delete from app.mcp_oauth_codes where board_id = b;
      return true;
    end if;
    if coalesce(p->>'rid', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'code', '') !~ '^[0-9a-f]{64}$'
      or coalesce(p->>'binding', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'challenge', '') !~ '^[A-Za-z0-9_-]{43}$'
    then return false; end if;
    delete from app.mcp_oauth_codes where board_id = b and expires_at < now() - interval '10 minutes';
    -- Only an explicit true turns details on; anything else stays off.
    insert into app.mcp_oauth_codes (request_id, board_id, code_hash, binding, challenge, expires_at, details)
    values (p->>'rid', b, decode(p->>'code', 'hex'), p->>'binding', p->>'challenge', now() + interval '2 minutes',
            coalesce(p->>'details', '') = 'true')
    on conflict do nothing;
    return found;
  end if;

  if coalesce(p->>'proof', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'binding', '') !~ '^[0-9a-f]{64}$'
    or coalesce(p->>'access', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'refresh', '') !~ '^[0-9a-f]{64}$'
  then return false; end if;
  a := decode(p->>'access', 'hex');
  r := decode(p->>'refresh', 'hex');

  if p_op = 'exchange' then
    select * into auth_code from app.mcp_oauth_codes
     where code_hash = decode(p->>'proof', 'hex') and not used and expires_at > now()
       and binding = p->>'binding' and challenge = p->>'challenge';
    if not found then return false; end if;
    b := auth_code.board_id;
    v_details := auth_code.details;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(b::text, 0));
    update app.mcp_oauth_codes set used = true where request_id = auth_code.request_id and not used;
    if not found then return false; end if;
    update app.mcp_oauth_codes set used = true
     where board_id = b and binding = auth_code.binding and not used;
    select * into old_link from app.mcp_oauth_links where board_id = b and binding = p->>'binding';
  elsif p_op = 'refresh' then
    select * into old_link from app.mcp_oauth_links
     where refresh_hash = decode(p->>'proof', 'hex') and binding = p->>'binding' and refresh_expires_at > now();
    if not found then return false; end if;
    b := old_link.board_id;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(b::text, 0));
    select * into old_link from app.mcp_oauth_links
     where board_id = b and binding = p->>'binding'
       and refresh_hash = decode(p->>'proof', 'hex') and refresh_expires_at > now();
    if not found then return false; end if;
    v_details := old_link.details;
  else
    return false;
  end if;

  delete from app.mcp_read_grants where key_hash = old_link.access_hash;
  insert into app.mcp_read_grants (key_hash, board_id, label, expires_at, details)
  values (a, b, 'S-DAY OAuth read', now() + interval '15 minutes', v_details);
  insert into app.mcp_oauth_links (board_id, binding, access_hash, refresh_hash, refresh_expires_at, details)
  values (b, p->>'binding', a, r, now() + interval '90 days', v_details)
  on conflict (board_id, binding) do update set access_hash = excluded.access_hash,
    refresh_hash = excluded.refresh_hash, refresh_expires_at = excluded.refresh_expires_at,
    details = excluded.details;
  return true;
end $$;
revoke all on function public.dday_mcp_oauth(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.dday_mcp_oauth(text, text, jsonb) to anon;
