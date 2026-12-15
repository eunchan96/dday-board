-- 앱 안 피드백: 보드 코드가 있는 사용자가 짧은 글을 보냄 (읽기는 Supabase 대시보드에서만)
-- - 스팸 방지: 보드마다 30초에 한 번, 하루 20개까지
create table if not exists app.feedback (
  id         bigint generated always as identity primary key,
  board_id   uuid references app.boards(id) on delete set null,
  kind       text not null check (kind in ('bug', 'idea', 'etc')),
  message    text not null check (char_length(message) between 1 and 2000),
  contact    text not null default '' check (char_length(contact) <= 100),
  ua         text not null default '' check (char_length(ua) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists feedback_created on app.feedback (created_at desc);
alter table app.feedback enable row level security;
revoke all on app.feedback from public, anon, authenticated;

create or replace function public.dday_feedback(p_code text, p_kind text, p_message text, p_contact text default '', p_ua text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_board uuid := app.board_for(p_code);
  v_msg text := trim(coalesce(p_message, ''));
begin
  if p_kind not in ('bug', 'idea', 'etc') or char_length(v_msg) < 1 or char_length(v_msg) > 2000 then
    raise exception 'invalid_feedback' using errcode = 'P0001';
  end if;
  if exists (select 1 from app.feedback where board_id = v_board and created_at > now() - interval '30 seconds') then
    raise exception 'feedback_too_fast' using errcode = 'P0001';
  end if;
  if (select count(*) from app.feedback where board_id = v_board and created_at > now() - interval '1 day') >= 20 then
    raise exception 'feedback_too_many' using errcode = 'P0001';
  end if;
  insert into app.feedback (board_id, kind, message, contact, ua)
  values (v_board, p_kind, v_msg, left(trim(coalesce(p_contact, '')), 100), left(coalesce(p_ua, ''), 300));
end $$;

revoke execute on function public.dday_feedback(text, text, text, text, text) from public;
grant execute on function public.dday_feedback(text, text, text, text, text) to anon, authenticated;
