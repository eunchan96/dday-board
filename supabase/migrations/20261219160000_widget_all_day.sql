-- 위젯 JSON(다가오는 일정)에 allDay · endAt · event(마감이 아닌 기타 일정) 추가.
-- 노션 임베드가 종일 / 시각 / 진행 중을 보여 줄 수 있게 하고, 끝나는 시각이 있는 기타 일정은 끝날 때까지 남긴다.
create or replace function public.dday_svc_widget(p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_board uuid;
  v_b app.boards;
  v_dstart timestamptz := app.study_day_start(app.study_day(now()));
  v_today timestamptz := date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
  v_palette text[] := array['#3D6BE0','#E0703D','#2E9E74','#9A5BD6','#C99A12','#D84C7E','#1E8FA8','#7A7F3A','#B5523B','#5A6FA8'];
  v_colors jsonb;
begin
  select * into v_b from app.boards
   where widget_key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  if v_b.id is null then return null; end if;
  v_board := v_b.id;
  select coalesce(jsonb_object_agg(n, coalesce(v_b.subject_colors ->> n, v_palette[((r - 1) % 10) + 1])), '{}'::jsonb)
    into v_colors
    from (select n, row_number() over (order by n collate "ko-KR-x-icu") r
            from (select distinct subject as n from app.tasks where board_id = v_board and not hidden and subject <> '') d) x;
  return jsonb_build_object(
    'now', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'today', to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD'),
    'upcoming', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'kind', t.kind, 'title', t.title,
               'label', app.widget_label(t, v_b.subject_short, v_b.etc_types),
               'subject', coalesce(v_b.subject_short ->> t.subject, t.subject),
               'due', to_char(t.due at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'd', to_char(t.due at time zone 'Asia/Seoul', 'YYYY-MM-DD'),
               'missing', t.missing, 'starred', t.starred,
               'allDay', t.all_day,
               'endAt', case when t.end_at is null then null
                             else to_char(t.end_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end,
               'event', (t.kind = 'etc' and coalesce(t.etc_type, '') <> 'todo'),
               'color', v_colors ->> t.subject,
               'c', app.widget_etc_color(t, v_b.etc_types)) order by t.due)
        from (select * from app.tasks t
               where t.board_id = v_board and not t.hidden and not t.done
                 and t.due >= v_today and t.due < v_today + interval '14 days'
                 and (case when t.kind = 'exam' then coalesce(t.end_at, t.due + interval '1 hour') > now()
                           when t.kind = 'etc' and t.end_at is not null then t.end_at > now()
                           else t.due > now() or t.missing end)
               order by t.due limit 60) t), '[]'::jsonb),
    'month', coalesce((
      select jsonb_agg(jsonb_build_object('d', d, 'kind', kind, 'title', title, 'done', done, 'c', c) order by d, due)
        from (select to_char(t.due at time zone 'Asia/Seoul', 'YYYY-MM-DD') as d, t.kind, t.due, t.done,
                     app.widget_etc_color(t, v_b.etc_types) as c,
                     app.widget_label(t, v_b.subject_short, v_b.etc_types) as title
                from app.tasks t
               where t.board_id = v_board and not t.hidden
                 and t.due >= date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' - interval '3 months' - interval '7 days'
                 and t.due <  date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' + interval '7 months' + interval '7 days'
               order by t.due limit 500) m), '[]'::jsonb),
    'study', jsonb_build_object(
      'today', coalesce((select sum(s.seconds) from app.study_sessions s
                          where s.board_id = v_board and not s.removed and s.started_at >= v_dstart), 0),
      'goal', v_b.study_goal * 60,
      'timer', v_b.study_timer,
      -- 오늘 공부 기록 (노션 임베드의 일간 기록): 과목 · 시작 · 끝 · 초
      'sessions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'subject', s.subject,
                 'start', to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                 'end', to_char(s.ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                 'seconds', s.seconds,
                 'c', v_colors ->> s.subject) order by s.started_at)
          from (select * from app.study_sessions x
                 where x.board_id = v_board and not x.removed and x.started_at >= v_dstart
                 order by x.started_at limit 100) s), '[]'::jsonb),
      'timerColor', v_colors ->> (v_b.study_timer ->> 'subject')));
end $$;
