-- 노션 임베드 일간 기록: 위젯 열쇠(읽기 전용)로 하루치 공부 기록을 날짜별로 읽음
-- - p_day가 비면 오늘(공부 날짜: 새벽 5시 기준). 오늘부터 400일 전까지만
create or replace function public.dday_svc_study_day(p_key text, p_day date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_b app.boards;
  v_today date := app.study_day(now());
  v_day date := coalesce(p_day, app.study_day(now()));
  v_palette text[] := array['#3D6BE0','#E0703D','#2E9E74','#9A5BD6','#C99A12','#D84C7E','#1E8FA8','#7A7F3A','#B5523B','#5A6FA8'];
  v_colors jsonb;
begin
  select * into v_b from app.boards
   where widget_key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  if v_b.id is null then return null; end if;
  if v_day > v_today or v_day < v_today - 400 then
    raise exception 'invalid_day' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_object_agg(n, coalesce(v_b.subject_colors ->> n, v_palette[((r - 1) % 10) + 1])), '{}'::jsonb)
    into v_colors
    from (select n, row_number() over (order by n collate "ko-KR-x-icu") r
            from (select distinct subject as n from app.tasks where board_id = v_b.id and not hidden and subject <> '') d) x;
  return jsonb_build_object(
    'day', to_char(v_day, 'YYYY-MM-DD'),
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'goal', v_b.study_goal * 60,
    'total', coalesce((select sum(s.seconds) from app.study_sessions s
                        where s.board_id = v_b.id and not s.removed and app.study_day(s.started_at) = v_day), 0),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'subject', s.subject,
               'start', to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'end', to_char(s.ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'seconds', s.seconds,
               'c', v_colors ->> s.subject) order by s.started_at)
        from (select * from app.study_sessions x
               where x.board_id = v_b.id and not x.removed and app.study_day(x.started_at) = v_day
               order by x.started_at limit 200) s), '[]'::jsonb),
    -- 오늘을 볼 때만 지금 돌고 있는 타이머 (공부 중 막대 · 합계에 더함)
    'timer', case when v_day = v_today then v_b.study_timer end,
    'timerColor', case when v_day = v_today then v_colors ->> (v_b.study_timer ->> 'subject') end);
end $$;

revoke execute on function public.dday_svc_study_day(text, date) from public;
grant execute on function public.dday_svc_study_day(text, date) to anon, authenticated;
