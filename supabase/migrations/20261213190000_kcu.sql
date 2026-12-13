-- 숭실사이버대(lms.kcu.ac) 연동
-- - Canvas가 아닌 자체 LMS라 토큰이 없어서, 가져올 때마다 포털에 로그인해야 한다.
--   그래서 사이버대 아이디 · 비밀번호를 Vault에 암호화해서 보관하고(사용자가 동의), 가져오기에만 쓴다.
-- - 보드에는 Vault 비밀값 id와 아이디 끝 3자리만 둔다. 화면에는 끝 3자리만 돌려준다.
-- - 가져온 항목은 스마트캠퍼스와 같은 tasks에 'canvas-kcu-…' id, source 'canvas'로 들어간다
--   (영상 = kind 'todo' → '영상 시청', 퀴즈 · 과제 · 토론 = assignment, 시험 = exam)

alter table app.boards
  add column kcu_secret    uuid,          -- vault.secrets.id ({"id":…,"pw":…})
  add column kcu_hint      text,          -- 아이디 끝 3자리. null이면 연동 안 됨
  add column kcu_synced_at timestamptz,
  add column kcu_error     text;

-- 연동 상태에 사이버대 정보 추가
create or replace function public.dday_canvas_status(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for(p_code);
  b app.boards;
begin
  select * into b from app.boards where id = v_board;
  return jsonb_build_object(
    'connected',   b.canvas_feed_url is not null or b.canvas_token_hint is not null,
    'feed',        b.canvas_feed_url is not null,
    'token',       b.canvas_token_hint is not null,
    'tokenHint',   b.canvas_token_hint,
    'origin',      b.canvas_api_origin,
    'syncedAt',    b.canvas_synced_at,
    'error',       b.canvas_error,
    'kcu',         b.kcu_hint is not null,
    'kcuHint',     b.kcu_hint,
    'kcuSyncedAt', b.kcu_synced_at,
    'kcuError',    b.kcu_error);
end $$;

-- 로그인 확인이 끝난 계정 저장 (kcu-sync 함수만)
create or replace function public.dday_svc_kcu_set(p_board uuid, p_id text, p_pw text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_secret uuid;
  v_val text := jsonb_build_object('id', p_id, 'pw', p_pw)::text;
begin
  select kcu_secret into v_secret from app.boards where id = p_board;
  if v_secret is null then
    v_secret := vault.create_secret(v_val, 'dday_kcu_login_' || p_board::text, 'S-DAY 숭실사이버대 로그인');
  else
    perform vault.update_secret(v_secret, v_val);
  end if;
  update app.boards
     set kcu_secret = v_secret, kcu_hint = right(p_id, 3), kcu_synced_at = null, kcu_error = null
   where id = p_board;
end $$;

-- 연동 해제: 저장한 아이디 · 비밀번호를 비운다 (가져온 일정은 남김)
create or replace function public.dday_kcu_clear(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for(p_code);
  v_secret uuid;
begin
  select kcu_secret into v_secret from app.boards where id = v_board;
  if v_secret is not null then perform vault.update_secret(v_secret, ''); end if;
  update app.boards set kcu_hint = null, kcu_synced_at = null, kcu_error = null where id = v_board;
  return public.dday_canvas_status(p_code);
end $$;

-- 가져올 보드와 계정 (kcu-sync 함수만)
create or replace function public.dday_svc_kcu_targets(p_code text default null)
returns table(board_id uuid, login jsonb)
language sql stable security definer set search_path = '' as $$
  select b.id, nullif(s.decrypted_secret, '')::jsonb
    from app.boards b
    join vault.decrypted_secrets s on s.id = b.kcu_secret
   where b.kcu_hint is not null
     and (p_code is null or b.code_hash = app.hash_code(p_code));
$$;

-- 가져온 항목 병합 (dday_svc_canvas_merge와 같은 규칙, 시험 종류 추가, 동기화 시각은 kcu_ 쪽에 기록)
create or replace function public.dday_svc_kcu_merge(p_board uuid, p_items jsonb, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_added int := 0;
  v_updated int := 0;
  v_room int;
  v_alias jsonb := coalesce((select subject_aliases from app.boards where id = p_board), '{}'::jsonb);
begin
  if p_error is not null then
    update app.boards set kcu_error = left(p_error, 300), kcu_synced_at = now() where id = p_board;
    return jsonb_build_object('added', 0, 'updated', 0, 'error', p_error);
  end if;

  with _items as (
    select distinct on (x->>'id') x->>'id' as id,
           left(coalesce(trim(x->>'title'), ''), 200) as title,
           left(coalesce(v_alias->>trim(x->>'subject'), trim(x->>'subject'), ''), 40) as subject,
           (x->>'due')::timestamptz as due,
           nullif(left(coalesce(x->>'link', ''), 300), '') as link,
           case when x ? 'submitted' then (x->>'submitted')::boolean end as submitted,
           case when x ? 'missing' then (x->>'missing')::boolean end as missing
    from jsonb_array_elements(p_items) x
    where coalesce(x->>'id', '') like 'canvas-kcu-%'
      and coalesce(trim(x->>'title'), '') <> ''
      and coalesce(x->>'due', '') <> ''
  )
  update app.tasks t
     set canvas_title   = i.title,
         canvas_subject = i.subject,
         canvas_due     = i.due,
         link           = coalesce(i.link, t.link),
         title          = case when t.title_custom   then t.title   else i.title   end,
         subject        = case when t.subject_custom then t.subject else i.subject end,
         due            = case when t.due_custom     then t.due     else i.due     end,
         missing        = coalesce(i.missing, t.missing) and not coalesce(i.submitted, false),
         done           = case
                            when coalesce(i.submitted, false) then true
                            when coalesce(i.missing, false) and t.done and t.done_at is null then false
                            else t.done end,
         done_at        = case when not t.done and coalesce(i.submitted, false) then now() else t.done_at end,
         updated_at     = now()
    from _items i
   where t.board_id = p_board and t.id = i.id
     and ( (t.canvas_title, t.canvas_subject, t.canvas_due) is distinct from (i.title, i.subject, i.due)
        or (i.link is not null and i.link is distinct from t.link)
        or (i.missing is not null and i.missing is distinct from t.missing)
        or (coalesce(i.submitted, false) and not t.done) );
  get diagnostics v_updated = row_count;

  v_room := greatest(0, 500 - (select count(*) from app.tasks where board_id = p_board));

  with _items as (
    select distinct on (x->>'id') x->>'id' as id,
           left(coalesce(trim(x->>'title'), ''), 200) as title,
           left(coalesce(v_alias->>trim(x->>'subject'), trim(x->>'subject'), ''), 40) as subject,
           (v_alias ? coalesce(trim(x->>'subject'), '')) as aliased,
           (x->>'due')::timestamptz as due,
           nullif(left(coalesce(x->>'link', ''), 300), '') as link,
           coalesce((x->>'submitted')::boolean, false) as submitted,
           coalesce((x->>'missing')::boolean, false) as missing,
           case x->>'kind' when 'todo' then 'todo' when 'exam' then 'exam' else 'assignment' end as kind
    from jsonb_array_elements(p_items) x
    where coalesce(x->>'id', '') like 'canvas-kcu-%'
      and coalesce(trim(x->>'title'), '') <> ''
      and coalesce(x->>'due', '') <> ''
  )
  insert into app.tasks (board_id, id, kind, subject, title, due, done, done_at, source, link,
                         canvas_title, canvas_subject, canvas_due, missing, subject_custom)
  select p_board, i.id, i.kind, i.subject, i.title, i.due,
         i.submitted or (i.due < now() and not i.missing),
         case when i.submitted then now() end,
         'canvas', i.link, i.title, i.subject, i.due, i.missing, i.aliased
    from _items i
   where not exists (select 1 from app.tasks t where t.board_id = p_board and t.id = i.id)
     and not (i.kind = 'todo' and (i.submitted or i.due < now()))
   order by i.due
   limit v_room;
  get diagnostics v_added = row_count;

  update app.boards set kcu_synced_at = now(), kcu_error = null where id = p_board;
  return jsonb_build_object('added', v_added, 'updated', v_updated);
end $$;

grant execute on function public.dday_kcu_clear(text) to anon;
revoke execute on function public.dday_svc_kcu_set(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.dday_svc_kcu_targets(text) from public, anon, authenticated;
revoke execute on function public.dday_svc_kcu_merge(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.dday_svc_kcu_set(uuid, text, text) to service_role;
grant execute on function public.dday_svc_kcu_targets(text) to service_role;
grant execute on function public.dday_svc_kcu_merge(uuid, jsonb, text) to service_role;

-- 보드 코드 → 보드 id (서버 함수만)
create or replace function public.dday_svc_board_id(p_code text)
returns uuid language sql stable security definer set search_path = '' as $$ select app.board_for(p_code) $$;
revoke execute on function public.dday_svc_board_id(text) from public, anon, authenticated;
grant execute on function public.dday_svc_board_id(text) to service_role;

-- 하루 3번 (스마트캠퍼스 가져오기 6분 뒤)
select cron.schedule('dday-kcu-sync', '9 4,12,22 * * *', $$
  select net.http_post(
    url := 'https://azwiggxcvmeppkfvdbln.supabase.co/functions/v1/kcu-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'dday_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
