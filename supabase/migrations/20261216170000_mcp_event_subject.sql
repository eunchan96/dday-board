-- list_events also returns the subject (course name) of each item, as the app shows it next to
-- the title. It is part of the basic answer, not an opt-in detail. An item without a subject
-- returns null.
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
    select t.id, t.title, t.subject, t.kind, t.source, t.due, t.end_at, t.all_day, t.location, t.memo, t.starred, t.done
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
        'title', title, 'subject', nullif(subject, ''), 'kind', kind, 'source', source,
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
