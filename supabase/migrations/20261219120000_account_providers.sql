-- 한 보드에 구글과 카카오를 함께 연결할 수 있게 한다(종류마다 하나씩).
-- 구글과 카카오 로그인은 Supabase Auth에서 서로 다른 사용자라, boards.owner_id(계정 하나) 대신
-- (보드, 로그인 종류) 단위로 계정을 묶는 표를 둔다. 보드 코드가 기본 열쇠이고 계정은 복구용일 뿐이라는 점은 그대로다.
-- boards.owner_id는 더 쓰지 않는다(기존 값은 아래에서 새 표로 옮겼다).

create table if not exists app.board_accounts (
  board_id   uuid not null references app.boards(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  provider   text not null check (provider in ('google', 'kakao')),
  created_at timestamptz not null default now(),
  primary key (board_id, provider),
  unique (board_id, user_id)
);
create index if not exists board_accounts_user_idx on app.board_accounts (user_id);
alter table app.board_accounts enable row level security;
revoke all on app.board_accounts from public, anon, authenticated;

insert into app.board_accounts (board_id, user_id, provider)
select b.id, b.owner_id,
       coalesce((select i.provider from auth.identities i
                  where i.user_id = b.owner_id and i.provider in ('google', 'kakao')
                  order by i.last_sign_in_at desc nulls last limit 1), 'google')
  from app.boards b
 where b.owner_id is not null
   and exists (select 1 from auth.users u where u.id = b.owner_id)
on conflict do nothing;

-- 지금 로그인한 계정이 어느 쪽(구글 · 카카오)으로 로그인했는지
create or replace function app.account_provider(p_uid uuid)
returns text language sql stable security definer set search_path = '' as $$
  select i.provider from auth.identities i
   where i.user_id = p_uid and i.provider in ('google', 'kakao')
   order by i.last_sign_in_at desc nulls last limit 1
$$;

-- 보드 코드를 아는 사람만 연결할 수 있다. 한 보드에 구글 하나 + 카카오 하나, 한 계정에 보드 20개까지.
create or replace function public.dday_account_link(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_board uuid;
  v_provider text;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  v_board := app.board_for(p_code);
  v_provider := app.account_provider(v_uid);
  if v_provider is null then raise exception 'unsupported_provider' using errcode = 'P0001'; end if;
  if exists (select 1 from app.board_accounts where board_id = v_board and provider = v_provider and user_id <> v_uid) then
    raise exception 'board_owned' using errcode = 'P0001';
  end if;
  if (select count(*) from app.board_accounts where user_id = v_uid and board_id <> v_board) >= 20 then
    raise exception 'too_many_boards' using errcode = 'P0001';
  end if;
  insert into app.board_accounts (board_id, user_id, provider) values (v_board, v_uid, v_provider) on conflict do nothing;
  return jsonb_build_object('linked', true, 'provider', v_provider);
end $$;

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
    from app.boards b where exists (select 1 from app.board_accounts a where a.board_id = b.id and a.user_id = v_uid)
  ), '[]'::jsonb);
end $$;

-- 연결된 어느 계정으로든 보드 코드를 새로 만들 수 있다(이전 코드는 즉시 못 씀, 새 코드는 이 응답에서 한 번만 보임)
create or replace function public.dday_account_recover(p_board uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea := extensions.gen_random_bytes(20);
  raw text := '';
  i int;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not exists (select 1 from app.board_accounts where board_id = p_board and user_id = v_uid) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  for i in 0..19 loop
    raw := raw || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  update app.boards set code_hash = app.hash_code(raw) where id = p_board;
  return substr(raw, 1, 5) || '-' || substr(raw, 6, 5) || '-' || substr(raw, 11, 5) || '-' || substr(raw, 16, 5);
end $$;

-- 로그인 없이 보드 코드로: 어느 계정이 연결돼 있는지
create or replace function public.dday_account_state(p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_board uuid := app.board_for(p_code);
begin
  return jsonb_build_object(
    'linked', exists (select 1 from app.board_accounts where board_id = v_board),
    'providers', coalesce((select jsonb_agg(provider order by provider) from app.board_accounts where board_id = v_board), '[]'::jsonb));
end $$;

-- 연결 해제. 종류를 주면 그 계정만, 안 주면 전부. 그 계정에 연결된 보드가 더 없으면 계정 기록(이메일)도 지운다.
drop function if exists public.dday_account_unlink(text);
create or replace function public.dday_account_unlink(p_code text, p_provider text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for(p_code);
  v_users uuid[];
begin
  if p_provider is not null and p_provider not in ('google', 'kakao') then
    raise exception 'unsupported_provider' using errcode = 'P0001';
  end if;
  with gone as (
    delete from app.board_accounts where board_id = v_board and (p_provider is null or provider = p_provider) returning user_id
  ) select coalesce(array_agg(user_id), '{}') into v_users from gone;
  delete from auth.users u
   where u.id = any (v_users) and not exists (select 1 from app.board_accounts a where a.user_id = u.id);
  return jsonb_build_object(
    'linked', exists (select 1 from app.board_accounts where board_id = v_board),
    'providers', coalesce((select jsonb_agg(provider order by provider) from app.board_accounts where board_id = v_board), '[]'::jsonb));
end $$;

-- 로그인만 하고 연결하지 않았거나 되찾을 보드가 없던 계정 기록을 지운다(연결된 보드가 있으면 아무 일도 하지 않는다)
create or replace function public.dday_account_forget()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if exists (select 1 from app.board_accounts where user_id = v_uid) then
    return jsonb_build_object('forgotten', false);
  end if;
  delete from auth.users where id = v_uid;
  return jsonb_build_object('forgotten', true);
end $$;

revoke all on function public.dday_account_link(text), public.dday_account_boards(), public.dday_account_recover(uuid), public.dday_account_forget() from public, anon;
grant execute on function public.dday_account_link(text), public.dday_account_boards(), public.dday_account_recover(uuid), public.dday_account_forget() to authenticated;
revoke all on function public.dday_account_state(text), public.dday_account_unlink(text, text) from public;
grant execute on function public.dday_account_state(text), public.dday_account_unlink(text, text) to anon, authenticated;
