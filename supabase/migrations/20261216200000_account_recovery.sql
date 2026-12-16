-- 선택 기능: 구글 계정을 보드에 연결해 두면 보드 코드를 잃어도 로그인으로 보드를 되찾는다.
-- 로그인은 Supabase Auth(구글)가 맡고, 서버에는 계정 id(auth.uid())만 boards.owner_id에 묶는다.
-- 보드 코드는 해시만 저장하므로 "원래 코드"를 돌려줄 수는 없다. 되찾으면 코드를 새로 만들어 한 번만 보여 준다.
-- 보드 코드가 여전히 기본 열쇠이고, 계정은 복구용일 뿐이다.

create index if not exists boards_owner_idx on app.boards (owner_id) where owner_id is not null;

-- 로그인한 계정에 보드 연결 (보드 코드를 아는 사람만 연결할 수 있다). 한 계정에 보드 여러 개, 한 보드에 계정은 하나.
create or replace function public.dday_account_link(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_board uuid;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  v_board := app.board_for(p_code);
  if exists (select 1 from app.boards where id = v_board and owner_id is not null and owner_id <> v_uid) then
    raise exception 'board_owned' using errcode = 'P0001';
  end if;
  if (select count(*) from app.boards where owner_id = v_uid and id <> v_board) >= 20 then
    raise exception 'too_many_boards' using errcode = 'P0001';
  end if;
  update app.boards set owner_id = v_uid where id = v_board;
  return jsonb_build_object('linked', true);
end $$;

-- 내 계정에 연결된 보드 목록 (어느 보드인지 알아볼 수 있는 정보만)
create or replace function public.dday_account_boards()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', b.id,
      'createdAt', b.created_at,
      'tasks', (select count(*) from app.tasks t where t.board_id = b.id),
      'lastEdit', (select max(t.updated_at) from app.tasks t where t.board_id = b.id),
      'nickname', (select p.nickname from app.study_profiles p where p.board_id = b.id)
    ) order by b.created_at)
    from app.boards b where b.owner_id = v_uid
  ), '[]'::jsonb);
end $$;

-- 보드 코드를 새로 만든다(이전 코드는 즉시 못 씀). 내 계정에 연결된 보드만, 새 코드는 이 응답에서 한 번만 보인다.
create or replace function public.dday_account_recover(p_board uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- 헷갈리는 0,O,1,I 제외
  bytes bytea := extensions.gen_random_bytes(20);
  raw text := '';
  i int;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not exists (select 1 from app.boards where id = p_board and owner_id = v_uid) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  for i in 0..19 loop
    raw := raw || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  update app.boards set code_hash = app.hash_code(raw) where id = p_board;
  return substr(raw, 1, 5) || '-' || substr(raw, 6, 5) || '-' || substr(raw, 11, 5) || '-' || substr(raw, 16, 5);
end $$;

-- 로그인 없이 보드 코드로: 이 보드에 계정이 연결돼 있는지, 연결 끊기
create or replace function public.dday_account_state(p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_board uuid := app.board_for(p_code);
begin
  return jsonb_build_object('linked', exists (select 1 from app.boards where id = v_board and owner_id is not null));
end $$;

create or replace function public.dday_account_unlink(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_board uuid := app.board_for(p_code);
begin
  update app.boards set owner_id = null where id = v_board;
  return jsonb_build_object('linked', false);
end $$;

revoke all on function public.dday_account_link(text), public.dday_account_boards(), public.dday_account_recover(uuid) from public, anon;
grant execute on function public.dday_account_link(text), public.dday_account_boards(), public.dday_account_recover(uuid) to authenticated;
revoke all on function public.dday_account_state(text), public.dday_account_unlink(text) from public;
grant execute on function public.dday_account_state(text), public.dday_account_unlink(text) to anon, authenticated;
