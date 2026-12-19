-- 구글 계정 정보(이메일 등)를 남기지 않기 위한 정리.
-- 연결 해제로 그 계정에 연결된 보드가 더 없으면 Supabase Auth의 계정 기록도 함께 지운다.
-- 보드와 보드의 일정·기록은 그대로다. 보드 코드가 기본 열쇠이고 계정은 복구용일 뿐이다.

create or replace function public.dday_account_unlink(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for(p_code);
  v_owner uuid;
begin
  select owner_id into v_owner from app.boards where id = v_board;
  update app.boards set owner_id = null where id = v_board;
  if v_owner is not null and not exists (select 1 from app.boards where owner_id = v_owner) then
    delete from auth.users where id = v_owner;
  end if;
  return jsonb_build_object('linked', false);
end $$;

-- 로그인만 하고 연결하지 않았거나 되찾을 보드가 없던 계정의 기록을 지운다(연결된 보드가 있으면 아무 일도 하지 않는다).
create or replace function public.dday_account_forget()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if exists (select 1 from app.boards where owner_id = v_uid) then
    return jsonb_build_object('forgotten', false);
  end if;
  delete from auth.users where id = v_uid;
  return jsonb_build_object('forgotten', true);
end $$;

revoke all on function public.dday_account_unlink(text) from public;
grant execute on function public.dday_account_unlink(text) to anon, authenticated;
revoke all on function public.dday_account_forget() from public, anon;
grant execute on function public.dday_account_forget() to authenticated;
