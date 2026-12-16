-- One OAuth server for every board. The board is found from the board code typed at
-- approval, then carried by the authorization code, the read grant and the refresh
-- token. Several apps (ChatGPT, Claude) can be connected to the same board at once:
-- links are kept per (board, app binding) instead of one per board.

-- The server key now only proves that the caller is the S-DAY OAuth server. Its hash
-- moves over from the old single-board mapping, so the deployed key keeps working.
create table app.mcp_oauth_server (
  server_hash bytea primary key check (octet_length(server_hash) = 32)
);
alter table app.mcp_oauth_server enable row level security;
revoke all on app.mcp_oauth_server from public, anon, authenticated;
insert into app.mcp_oauth_server (server_hash) select server_hash from app.mcp_oauth_config;

alter table app.mcp_oauth_codes drop constraint mcp_oauth_codes_board_id_fkey;
alter table app.mcp_oauth_codes
  add constraint mcp_oauth_codes_board_id_fkey foreign key (board_id) references app.boards(id) on delete cascade;
alter table app.mcp_oauth_links drop constraint mcp_oauth_links_board_id_fkey;
alter table app.mcp_oauth_links drop constraint mcp_oauth_links_pkey;
alter table app.mcp_oauth_links add constraint mcp_oauth_links_pkey primary key (board_id, binding);
alter table app.mcp_oauth_links
  add constraint mcp_oauth_links_board_id_fkey foreign key (board_id) references app.boards(id) on delete cascade;
-- Refresh finds its link by the refresh token alone.
create unique index mcp_oauth_links_refresh_idx on app.mcp_oauth_links (refresh_hash);

drop function app.mcp_oauth_board(text);
drop table app.mcp_oauth_config;

-- Each board's approvals, exchanges and refreshes are serialized by an advisory lock on
-- that board. Consent and revocation need the exact board code; the board is whichever
-- board that code belongs to.
create or replace function public.dday_mcp_oauth(p_server text, p_op text, p jsonb)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  b uuid;
  a bytea;
  r bytea;
  auth_code app.mcp_oauth_codes%rowtype;
  old_link app.mcp_oauth_links%rowtype;
begin
  if p is null or jsonb_typeof(p) <> 'object' or coalesce(p_server, '') !~ '^[0-9a-f]{64}$' or not exists (
    select 1 from app.mcp_oauth_server
     where server_hash = pg_catalog.sha256(pg_catalog.convert_to(p_server, 'UTF8'))
  ) then return false; end if;

  if p_op in ('approve', 'revoke') then
    if length(coalesce(p->>'board_code', '')) > 80 then return false; end if;
    select id into b from app.boards where code_hash = app.hash_code(p->>'board_code');
    if b is null then return false; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(b::text, 0));
    if p_op = 'revoke' then
      -- Disconnects every app connected to this board.
      delete from app.mcp_read_grants
       where key_hash in (select access_hash from app.mcp_oauth_links where board_id = b);
      delete from app.mcp_oauth_links where board_id = b;
      delete from app.mcp_oauth_codes where board_id = b;
      return true;
    end if;
    if coalesce(p->>'rid', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'code', '') !~ '^[0-9a-f]{64}$'
      or coalesce(p->>'binding', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'challenge', '') !~ '^[A-Za-z0-9_-]{43}$'
    then return false; end if;
    delete from app.mcp_oauth_codes where board_id = b and expires_at < now() - interval '10 minutes';
    insert into app.mcp_oauth_codes (request_id, board_id, code_hash, binding, challenge, expires_at)
    values (p->>'rid', b, decode(p->>'code', 'hex'), p->>'binding', p->>'challenge', now() + interval '2 minutes')
    on conflict do nothing;
    return found;
  end if;

  if coalesce(p->>'proof', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'binding', '') !~ '^[0-9a-f]{64}$'
    or coalesce(p->>'access', '') !~ '^[0-9a-f]{64}$' or coalesce(p->>'refresh', '') !~ '^[0-9a-f]{64}$'
  then return false; end if;
  a := decode(p->>'access', 'hex');
  r := decode(p->>'refresh', 'hex');

  if p_op = 'exchange' then
    select * into auth_code from app.mcp_oauth_codes
     where code_hash = decode(p->>'proof', 'hex') and not used and expires_at > now()
       and binding = p->>'binding' and challenge = p->>'challenge';
    if not found then return false; end if;
    b := auth_code.board_id;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(b::text, 0));
    update app.mcp_oauth_codes set used = true where request_id = auth_code.request_id and not used;
    if not found then return false; end if;
    -- Older, unexchanged approvals must not replace the newly connected app on this board.
    update app.mcp_oauth_codes set used = true
     where board_id = b and binding = auth_code.binding and not used;
    select * into old_link from app.mcp_oauth_links where board_id = b and binding = p->>'binding';
  elsif p_op = 'refresh' then
    select * into old_link from app.mcp_oauth_links
     where refresh_hash = decode(p->>'proof', 'hex') and binding = p->>'binding' and refresh_expires_at > now();
    if not found then return false; end if;
    b := old_link.board_id;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(b::text, 0));
    select * into old_link from app.mcp_oauth_links
     where board_id = b and binding = p->>'binding'
       and refresh_hash = decode(p->>'proof', 'hex') and refresh_expires_at > now();
    if not found then return false; end if;
  else
    return false;
  end if;

  delete from app.mcp_read_grants where key_hash = old_link.access_hash;
  insert into app.mcp_read_grants (key_hash, board_id, label, expires_at)
  values (a, b, 'S-DAY OAuth read', now() + interval '15 minutes');
  insert into app.mcp_oauth_links (board_id, binding, access_hash, refresh_hash, refresh_expires_at)
  values (b, p->>'binding', a, r, now() + interval '90 days')
  on conflict (board_id, binding) do update set access_hash = excluded.access_hash,
    refresh_hash = excluded.refresh_hash, refresh_expires_at = excluded.refresh_expires_at;
  return true;
end $$;
revoke all on function public.dday_mcp_oauth(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.dday_mcp_oauth(text, text, jsonb) to anon;
