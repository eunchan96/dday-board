-- 노션 타이머 임베드: 위젯 열쇠(읽기 전용)와 따로 타이머를 켜고 끌 수 있는 "타이머 열쇠"
-- - 열쇠는 해시만 저장 (만든 직후에만 원본을 볼 수 있고, 다시 만들면 이전 열쇠는 막힘)
-- - 열쇠로 할 수 있는 일은 세 가지뿐: 타이머 상태 읽기, 타이머 상태 쓰기, 공부 기록 하나 올리기
--   (앱의 dday_timer · dday_timer_set · dday_study_add와 같은 규칙)
alter table app.boards add column if not exists timer_key_hash text unique;

create or replace function app.board_for_timer_key(p_key text)
returns uuid language plpgsql stable set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from app.boards
   where timer_key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  if v_id is null then
    raise exception 'invalid_key' using errcode = 'P0001';
  end if;
  return v_id;
end $$;

create or replace function public.dday_timer_key(p_code text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for(p_code);
  v_key text;
begin
  v_key := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_');
  update app.boards set timer_key_hash = encode(extensions.digest(v_key, 'sha256'), 'hex') where id = v_board;
  return v_key;
end $$;

create or replace function public.dday_timer_key_status(p_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select timer_key_hash is not null from app.boards where id = app.board_for(p_code);
$$;

-- 타이머 상태 + 임베드가 고를 과목(색 포함) + 오늘 공부 시간 · 목표
create or replace function public.dday_svc_timer(p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for_timer_key(p_key);
  v_b app.boards;
  v_dstart timestamptz := app.study_day_start(app.study_day(now()));
  v_palette text[] := array['#3D6BE0','#E0703D','#2E9E74','#9A5BD6','#C99A12','#D84C7E','#1E8FA8','#7A7F3A','#B5523B','#5A6FA8'];
  v_colors jsonb;
begin
  select * into v_b from app.boards where id = v_board;
  select coalesce(jsonb_object_agg(n, coalesce(v_b.subject_colors ->> n, v_palette[((r - 1) % 10) + 1])), '{}'::jsonb)
    into v_colors
    from (select n, row_number() over (order by n collate "ko-KR-x-icu") r
            from (select distinct subject as n from app.tasks where board_id = v_board and not hidden and subject <> '') d) x;
  return jsonb_build_object(
    'timer', v_b.study_timer,
    'subjects', v_colors,
    'goal', v_b.study_goal * 60,
    'today', coalesce((select sum(s.seconds) from app.study_sessions s
                        where s.board_id = v_board and not s.removed and s.started_at >= v_dstart), 0));
end $$;

create or replace function public.dday_svc_timer_set(p_key text, p_state jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for_timer_key(p_key);
  v_at numeric;
begin
  if jsonb_typeof(p_state) <> 'object' or length(p_state::text) > 2000 then
    raise exception 'invalid_timer' using errcode = 'P0001';
  end if;
  begin
    v_at := (p_state->>'updatedAt')::numeric;
  exception when others then
    raise exception 'invalid_timer' using errcode = 'P0001';
  end;
  if v_at is null then raise exception 'invalid_timer' using errcode = 'P0001'; end if;
  update app.boards
  set study_timer = p_state
  where id = v_board
    and (study_timer is null or coalesce((study_timer->>'updatedAt')::numeric, 0) < v_at);
  return (select study_timer from app.boards where id = v_board);
end $$;

create or replace function public.dday_svc_study_add(p_key text, p_session jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for_timer_key(p_key);
  v_start timestamptz;
  v_end timestamptz;
  v_sec int;
  v_row app.study_sessions;
begin
  begin
    v_start := (p_session->>'startedAt')::timestamptz;
    v_end   := (p_session->>'endedAt')::timestamptz;
    v_sec   := (p_session->>'seconds')::int;
  exception when others then
    raise exception 'invalid_session' using errcode = 'P0001';
  end;
  if v_start is null or v_end is null or v_sec is null
     or coalesce(p_session->>'id', '') = ''
     or v_end < v_start
     or v_end > now() + interval '5 minutes'
     or v_start < now() - interval '40 days'
     or v_sec < 1 or v_sec > extract(epoch from (v_end - v_start)) + 120 then
    raise exception 'invalid_session' using errcode = 'P0001';
  end if;
  if (select count(*) from app.study_sessions where board_id = v_board) >= 20000
     and not exists (select 1 from app.study_sessions where board_id = v_board and id = p_session->>'id') then
    raise exception 'too_many_sessions' using errcode = 'P0001';
  end if;
  -- 앱에서 지운 기록을 다시 살리지 않도록, 이미 있는 기록은 그대로 둔다
  insert into app.study_sessions as s (board_id, id, subject, task_id, plan_id, started_at, ended_at, seconds)
  values (v_board, left(p_session->>'id', 40), left(coalesce(trim(p_session->>'subject'), ''), 40),
          nullif(left(p_session->>'taskId', 40), ''), nullif(left(p_session->>'planId', 40), ''),
          v_start, v_end, v_sec)
  on conflict (board_id, id) do nothing;
  select * into v_row from app.study_sessions where board_id = v_board and id = left(p_session->>'id', 40);
  return app.study_session_json(v_row);
end $$;

revoke execute on function public.dday_timer_key(text), public.dday_timer_key_status(text),
  public.dday_svc_timer(text), public.dday_svc_timer_set(text, jsonb), public.dday_svc_study_add(text, jsonb) from public;
grant execute on function public.dday_timer_key(text), public.dday_timer_key_status(text),
  public.dday_svc_timer(text), public.dday_svc_timer_set(text, jsonb), public.dday_svc_study_add(text, jsonb) to anon, authenticated;
