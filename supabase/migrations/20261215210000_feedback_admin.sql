-- 받은 피드백 보기: 관리자로 표시한 보드에서만 목록을 읽을 수 있음
-- 관리자 표시는 Supabase SQL 편집기에서 한 번만:
--   update app.boards set is_admin = true where code_hash = app.hash_code('내 보드 코드');
alter table app.boards add column if not exists is_admin boolean not null default false;
alter table app.feedback add column if not exists read_at timestamptz;

create or replace function public.dday_feedback_list(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_board uuid := app.board_for(p_code);
begin
  if not exists (select 1 from app.boards where id = v_board and is_admin) then
    raise exception 'not_admin' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'unread', (select count(*) from app.feedback where read_at is null),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', f.id, 'kind', f.kind, 'message', f.message, 'contact', f.contact, 'ua', f.ua,
               'at', to_char(f.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'unread', f.read_at is null) order by f.created_at desc)
        from (select * from app.feedback order by created_at desc limit 100) f), '[]'::jsonb));
end $$;

create or replace function public.dday_feedback_read(p_code text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_board uuid := app.board_for(p_code);
begin
  if not exists (select 1 from app.boards where id = v_board and is_admin) then
    raise exception 'not_admin' using errcode = 'P0001';
  end if;
  update app.feedback set read_at = now() where read_at is null;
end $$;

revoke execute on function public.dday_feedback_list(text), public.dday_feedback_read(text) from public;
grant execute on function public.dday_feedback_list(text), public.dday_feedback_read(text) to anon, authenticated;
