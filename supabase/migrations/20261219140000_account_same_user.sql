-- 같은 사람이 구글과 카카오로 로그인했는데 Supabase가 같은 이메일의 두 로그인을 한 사용자로 합친 경우에도
-- 두 종류를 모두 연결해 둘 수 있게 한다. (보드, 로그인 종류)가 기본 키라서 (보드, 사용자) 유일 제한은 필요 없다.
-- 이 제한이 있으면 두 번째 종류를 연결해도 조용히 무시되어, 화면에는 계속 "연결"로 보였다.
alter table app.board_accounts drop constraint if exists board_accounts_board_id_user_id_key;
