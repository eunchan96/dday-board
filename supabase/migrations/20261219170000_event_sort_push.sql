-- 1) 위젯: 같은 날 안에서는 시각 순으로, 종일은 맨 뒤 (임베드 · 안드로이드 위젯이 서버 순서를 그대로 씀)
-- 2) 알림: 종일 여부와 기타 일정 여부를 알림 글에 전달 ("마감 n 전" 대신 "일정 n 전")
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
               'c', app.widget_etc_color(t, v_b.etc_types))
               order by (t.due at time zone 'Asia/Seoul')::date, t.all_day, t.due)
        from (select * from app.tasks t
               where t.board_id = v_board and not t.hidden and not t.done
                 and t.due >= v_today and t.due < v_today + interval '14 days'
                 and (case when t.kind = 'exam' then coalesce(t.end_at, t.due + interval '1 hour') > now()
                           when t.kind = 'etc' and t.end_at is not null then t.end_at > now()
                           else t.due > now() or t.missing end)
               order by (t.due at time zone 'Asia/Seoul')::date, t.all_day, t.due limit 60) t), '[]'::jsonb),
    'month', coalesce((
      select jsonb_agg(jsonb_build_object('d', d, 'kind', kind, 'title', title, 'done', done, 'c', c) order by d, all_day, due)
        from (select to_char(t.due at time zone 'Asia/Seoul', 'YYYY-MM-DD') as d, t.kind, t.due, t.done, t.all_day,
                     app.widget_etc_color(t, v_b.etc_types) as c,
                     app.widget_label(t, v_b.subject_short, v_b.etc_types) as title
                from app.tasks t
               where t.board_id = v_board and not t.hidden
                 and t.due >= date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' - interval '3 months' - interval '7 days'
                 and t.due <  date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' + interval '7 months' + interval '7 days'
               order by (t.due at time zone 'Asia/Seoul')::date, t.all_day, t.due limit 500) m), '[]'::jsonb),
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


create or replace function public.dday_svc_push_due()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'subId', c.sub_id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
      'taskId', t.id, 'title', t.title, 'subject', t.subject, 'kind', t.kind,
      'location', t.location, 'due', t.due, 'lead', c.lead,
      'allDay', t.all_day, 'event', (t.kind = 'etc' and coalesce(t.etc_type, '') <> 'todo')))
    from (
      select s.id as sub_id, t.board_id, t.id as task_id,
             (select min(l) from unnest(s.leads) l
               where now() >= t.due - make_interval(mins => l) and (not t.all_day or l >= 1440)) as lead
      from app.push_subs s
      join app.tasks t on t.board_id = s.board_id
      where not t.done and not t.hidden
        and t.due > now()
        and t.due <= now() + make_interval(mins => coalesce((select max(l) from unnest(s.leads) l), 0))
    ) c
    join app.push_subs s on s.id = c.sub_id
    join app.tasks t on t.board_id = c.board_id and t.id = c.task_id
    where c.lead is not null
      and not exists (
        select 1 from app.push_sent p
        where p.sub_id = c.sub_id and p.task_id = c.task_id and p.due = t.due and p.lead <= c.lead)
  ), '[]'::jsonb);
end $$;
