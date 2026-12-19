-- 기존 "기타" 일정 중 시각이 없어서 23:59로 넣어 둔 것을 종일로 옮기는 일회성 작업.
-- supabase/migrations 가 아니라 maintenance 에 둔 이유: 데이터를 고치는 작업이라 배포 때 저절로 돌지 않게 하려고.
-- 순서: 1) 후보 확인(읽기 전용)  2) 뺄 것이 있으면 제외  3) 변환  4) 필요하면 되돌리기

-- 후보: 직접 넣은 기타 일정(할 일 종류 제외) 중 한국 시간 23:59(:00 또는 :59)이고 아직 종일이 아니며 끝나는 시각이 없는 것
--   * 기타의 "할 일"(etc_type = 'todo')은 마감이라 그대로 둠
--   * 스마트캠퍼스에서 가져온 것(source = 'canvas')은 동기화가 마감을 다시 쓰므로 건드리지 않음

-- 1) 확인 ─────────────────────────────────────────────
select b.id as board_id, t.id, t.title, t.etc_type,
       to_char(t.due at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI:SS') as due_kst, t.done
  from app.tasks t join app.boards b on b.id = t.board_id
 where t.kind = 'etc' and coalesce(t.etc_type, '') <> 'todo'
   and t.source <> 'canvas' and not t.all_day and t.end_at is null
   and to_char(t.due at time zone 'Asia/Seoul', 'HH24:MI') = '23:59'
 order by b.id, t.due;

-- 2~3) 변환 (되돌리기용으로 대상 id를 먼저 남김). 제외할 항목은 아래 where 끝에 `and t.id not in ('…')` 로 추가
create table if not exists app.etc_all_day_backup (board_id uuid, id text, due timestamptz, moved_at timestamptz default now());

with target as (
  select t.board_id, t.id, t.due from app.tasks t
   where t.kind = 'etc' and coalesce(t.etc_type, '') <> 'todo'
     and t.source <> 'canvas' and not t.all_day and t.end_at is null
     and to_char(t.due at time zone 'Asia/Seoul', 'HH24:MI') = '23:59'
), saved as (
  insert into app.etc_all_day_backup (board_id, id, due) select board_id, id, due from target returning 1
)
update app.tasks t
   set all_day = true, updated_at = now()      -- 마감(due)은 이미 그날 23:59라 그대로 두고 종일 표시만 켬
  from target
 where t.board_id = target.board_id and t.id = target.id;

-- 4) 되돌리기 (필요할 때만)
-- update app.tasks t set all_day = false, updated_at = now()
--   from app.etc_all_day_backup b where t.board_id = b.board_id and t.id = b.id;
