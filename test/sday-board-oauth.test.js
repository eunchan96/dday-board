import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { boardSettings, createOauthDatabase, createOauthHandler, oauthMetadata } from '../lib/sday-board-oauth.js';
import { oauthRoute } from '../lib/sday-oauth-route.js';
import mcpConfig from '../api/mcp-config.js';
import { createAuthorizer, createDatabaseReader, createMcpHandler, metadata } from '../lib/sday-mcp.js';

const A='11111111-1111-1111-1111-111111111111', B='22222222-2222-2222-2222-222222222222';
const ownerCode='ABCDE-FGHJK-LMNPR-STUVW', otherCode='VWUTS-RPNML-KJHGF-EDCBA', unknownCode='ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ';
const key=randomBytes(32).toString('hex');
const hash=v=>createHash('sha256').update(v).digest('hex');
const scope='sday:read';
const args={name:'list_events',arguments:{from:'2026-11-25',to:'2026-11-26'}};

test('board code approval, SDK PKCE and read-only data, rotation and immediate revocation',async (t)=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema app;
    revoke all on schema app from public,anon,authenticated;
    create function app.hash_code(text) returns text language sql immutable set search_path='' as
    $$ select encode(pg_catalog.sha256(pg_catalog.convert_to(upper(regexp_replace(coalesce($1,''),'[^A-Za-z0-9]','','g')),'UTF8')),'hex') $$;
    create table app.boards(id uuid primary key,code_hash text not null);
    create table app.tasks(board_id uuid references app.boards, id text, title text, kind text, source text,
      due timestamptz, end_at timestamptz, all_day boolean not null default false, hidden boolean not null default false,
      location text, memo text, starred boolean not null default false, done boolean not null default false,
      subject text not null default '');
    insert into app.boards values ('${A}',app.hash_code('${ownerCode}')),('${B}',app.hash_code('${otherCode}'));
    insert into app.tasks values
     ('${A}','1','Manual test','exam','manual','2026-11-25 02:00Z',null,false,false),
     ('${A}','2','LMS test','assignment','canvas','2026-11-25 03:00Z',null,false,false),
     ('${A}','3','Hidden test','exam','manual','2026-11-25 03:00Z',null,false,true),
     ('${B}','1','Other board test','exam','manual','2026-11-25 02:00Z',null,false,false);
  `);
  for(const name of ['20261125153000_mcp_read_events.sql','20261125154000_mcp_board_oauth.sql','20261216120000_mcp_oauth_multi_board.sql','20261216150000_mcp_read_details.sql','20261216170000_mcp_event_subject.sql']){
    await db.exec(await readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8'));
  }
  await db.query("insert into app.mcp_oauth_server values (decode($1,'hex'))",[hash(key)]);
  // Dedicated database client, with the same anonymous privileges as PostgREST.
  await db.exec('set role anon');
  await assert.rejects(db.exec('select * from app.mcp_oauth_server'),e=>e.code==='42501');
  await assert.rejects(db.exec("select app.dday_mcp_list_events_unchecked('','2026-11-25','2026-11-26','all')"),e=>e.code==='42501');
  let calls=0;
  const dataFetch=async (url,init)=>{
    assert.equal(init.headers.apikey,cfg.supabaseKey);
    const p=JSON.parse(init.body);
    try{
      if(url.pathname.endsWith('/dday_mcp_oauth')){
        return Response.json((await db.query('select public.dday_mcp_oauth($1,$2,$3) as ok',
          [p.p_server,p.p_op,p.p])).rows[0].ok);
      }
      calls++;
      return Response.json((await db.query('select public.dday_mcp_list_events($1,$2,$3,$4) as value',
        [p.p_key,p.p_from,p.p_to,p.p_source])).rows[0].value);
    }catch(e){return Response.json({code:e.code},{status:401});}
  };
  const dir=await mkdtemp(join(tmpdir(),'sday-board-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const crt=join(dir,'preview.crt'), pem=join(dir,'preview.key');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',pem,'-out',crt],{stdio:'pipe'});
  const certificate=await readFile(crt,'utf8');
  const trust=tls.getCACertificates('default');
  tls.setDefaultCACertificates([...trust,certificate]);
  t.after(()=>tls.setDefaultCACertificates(trust));
  const server=createServer({cert:certificate,key:await readFile(pem)},(req,res)=>{
    if(req.url==='/api/mcp') return mcp(req,res);
    if(req.url==='/.well-known/oauth-protected-resource/api/mcp'){
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(metadata(cfg)));return;
    }
    return (routes[new URL(req.url,cfg.issuer).pathname] ?? ((_req,res)=>res.writeHead(404).end()))(req,res);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const resource='https://127.0.0.1:'+server.address().port+'/api/mcp';
  const env={SDAY_MCP_AUTH_MODE:'board',SDAY_MCP_RESOURCE:resource,SDAY_SUPABASE_URL:'https://database.example',
    SDAY_MCP_OAUTH_REDIRECT:'https://chatgpt.com/connector/oauth/example-flow',SDAY_MCP_OAUTH_CLIENT:'sday-preview-client',
    SDAY_MCP_OAUTH_SERVER_KEY:key,SDAY_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic'};
  const cfg=boardSettings(env);
  const routes=Object.fromEntries(['/.well-known/oauth-authorization-server','/api/mcp-oauth/authorize',
    '/api/mcp-oauth/token','/api/mcp-oauth/revoke'].map(path=>[path,
      oauthRoute(path,env,c=>createOauthHandler(c,createOauthDatabase(c,dataFetch)))]));
  const mcp=createMcpHandler({config:cfg,authorize:createAuthorizer(cfg),read:createDatabaseReader(cfg,dataFetch)});
  const fetcher=(u,init={})=>{
    assert.equal(new URL(u).origin,cfg.issuer);
    return fetch(u,{...init,redirect:'manual'});
  };

  let consent, tokens, verifier;
  const provider={
    redirectUrl:cfg.redirect,clientMetadata:{redirect_uris:[cfg.redirect],token_endpoint_auth_method:'none',
      grant_types:['authorization_code','refresh_token'],response_types:['code']},
    state:()=> 'test-state',
    clientInformation:()=>({client_id:cfg.client,issuer:cfg.issuer}),
    tokens:()=>tokens,saveTokens:v=>{tokens=v;},redirectToAuthorization:u=>{consent=u;},
    saveCodeVerifier:v=>{verifier=v;},codeVerifier:()=>verifier,
  };
  const mc=new Client({name:'oauth-test',version:'1.0'});
  await mc.connect(new StreamableHTTPClientTransport(new URL(resource),{fetch:fetcher,authProvider:provider}));
  t.after(()=>mc.close());
  const noToken=await mc.callTool(args);
  assert.equal(noToken.isError,true);
  assert.equal(calls,0);
  const authOptions={serverUrl:resource,scope,fetchFn:fetcher,
    resourceMetadataUrl:new URL(/resource_metadata="([^"]+)"/.exec(noToken._meta['mcp/www_authenticate'][0])[1])};
  assert.equal(await auth(provider,authOptions),'REDIRECT');
  const bad=new URL(consent);
  bad.searchParams.set('redirect_uri','https://example.org/wrong');
  const wrongCallback=await fetcher(bad);
  assert.equal(wrongCallback.status,400);
  assert.deepEqual(await wrongCallback.json(),{error:'invalid_request',error_description:'callback_mismatch'});
  assert.equal((await fetcher(new URL(consent+'&state=extra'))).status,400);
  const screen=async path=>{
    const res=await fetcher(path);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    assert.match(res.headers.get('content-security-policy'),/connect-src 'self'; script-src 'nonce-[0-9a-f]{64}'/);
    assert.equal(res.headers.get('referrer-policy'),'strict-origin');
    const header=res.headers.get('set-cookie');
    assert.match(header,/^__Host-sday-mcp-consent-[0-9a-f]{64}=[0-9a-f]{64};/);
    assert.match(header,/Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=600/);
    const cookie=header.split(';')[0];
    const html=await res.text();
    assert.doesNotMatch(html,new RegExp(ownerCode));
    const formKey=/data-form-proof="([0-9a-f]{64})"/.exec(html)[1];
    const ticket=/name="ticket" value="([^"]+)"/.exec(html)[1];
    assert.notEqual(cookie.split('=')[1],formKey);
    assert.ok(!Buffer.from(ticket.split('.')[0],'base64url').toString().includes(formKey));
    return {cookie,ticket,formKey};
  };
  const origin=cfg.issuer;
  const submit=(path,info,board,from=origin)=>fetcher(cfg.issuer+'/api/mcp-oauth/'+path,{method:'POST',
    headers:{origin:from,cookie:info.cookie},body:new URLSearchParams({ticket:info.ticket,board_code:board})});
  const compat = new URL(consent);
  compat.searchParams.delete('scope');
  compat.searchParams.set('state','signed-client-state-'.repeat(70));
  compat.searchParams.set('client_extension','a-supported-opaque-client-parameter');
  assert.equal((await fetcher(compat)).status,200);
  compat.searchParams.set('resource','https://another.example/api/mcp');
  assert.equal((await fetcher(compat)).status,400);
  const pending=await screen(consent);
  const second=await screen(consent);
  assert.notEqual(pending.cookie.split('=')[0],second.cookie.split('=')[0]);
  const originalNow=Date.now();
  const mocked=t.mock.method(Date,'now',()=>originalNow+601000);
  try{
    const expired=await submit('authorize',second,ownerCode);
    assert.equal(expired.status,403);
    assert.match(await expired.text(),/consent_expired/);
  } finally {mocked.mock.restore();}
  const cookieWrong=await submit('authorize',{...pending,cookie:second.cookie},ownerCode);
  assert.equal(cookieWrong.status,403);
  assert.match(await cookieWrong.text(),/consent_cookie_missing/);
  const sameJar={...pending,cookie:pending.cookie+'; '+second.cookie};
  assert.equal((await submit('authorize',sameJar,ownerCode,'https://other.example')).status,403);
  assert.equal((await submit('authorize',pending,ownerCode,'null')).status,403);
  assert.equal((await submit('authorize',{...pending,cookie:''},ownerCode)).status,403);
  assert.equal((await submit('authorize',pending,unknownCode)).status,403);
  const legacyWrongBoard=await submit('authorize',sameJar,unknownCode);
  assert.equal(legacyWrongBoard.status,403);
  assert.match(await legacyWrongBoard.text(),/보드 코드 또는 승인 요청을 확인/);
  const jsSubmit=(proof,from=origin,fetchSite='same-origin')=>fetcher(cfg.issuer+'/api/mcp-oauth/authorize',{
    method:'POST',headers:{origin:from,'sec-fetch-site':fetchSite,'x-sday-consent-proof':proof},
    body:new URLSearchParams({ticket:pending.ticket,board_code:ownerCode}),
  });
  const otherProof=await jsSubmit(second.formKey);
  assert.equal(otherProof.status,403);
  assert.deepEqual(await otherProof.json(),{error:'consent_proof_invalid'});
  assert.equal((await jsSubmit(pending.formKey,'https://another.example')).status,403);
  assert.equal((await jsSubmit(pending.formKey,origin,'cross-site')).status,403);
  const approval=await jsSubmit(pending.formKey);
  assert.equal(approval.status,200);
  assert.equal(approval.headers.get('referrer-policy'),'no-referrer');
  assert.equal((await jsSubmit(pending.formKey)).status,403);
  assert.equal((await submit('authorize',pending,ownerCode)).status,403);
  const returnUrl=new URL((await approval.json()).callback);
  assert.equal(returnUrl.pathname,new URL(cfg.redirect).pathname);
  assert.equal(returnUrl.searchParams.get('iss'),origin);
  assert.equal(returnUrl.searchParams.get('state'),'test-state');
  assert.doesNotMatch(returnUrl.href,new RegExp(ownerCode));
  const authorizationCode=returnUrl.searchParams.get('code');
  const params={...authOptions,authorizationCode};
  await assert.rejects(auth({...provider,codeVerifier:()=> 'z'.repeat(43)},params),{name:'InvalidGrantError'});
  assert.equal(await auth(provider,params),'AUTHORIZED');
  await assert.rejects(auth(provider,params),{name:'InvalidGrantError'});
  const first=tokens;
  assert.notEqual(first.access_token,ownerCode);
  const initial=await mc.callTool(args);
  assert.deepEqual(initial.structuredContent.events.map(x=>x.title),['Manual test','LMS test']);
  assert.doesNotMatch(JSON.stringify(initial),/Other board|Hidden test|board_id|project_key/);

  const refreshBody={client_id:cfg.client,grant_type:'refresh_token',refresh_token:first.refresh_token,resource};
  const exchange=p=>fetcher(cfg.issuer+'/api/mcp-oauth/token',{method:'POST',body:new URLSearchParams(p)});
  assert.equal((await exchange({...refreshBody,resource:'https://other.example/mcp'})).status,400);
  const refreshed=await exchange({...refreshBody,client_extension:'opaque-client-value'});
  assert.equal(refreshed.status,200);
  tokens=await refreshed.json();
  assert.equal((await exchange(refreshBody)).status,400);
  await assert.rejects(createDatabaseReader(cfg,dataFetch)({...args.arguments,source:'all'},'Bearer '+first.access_token));
  assert.equal((await mc.callTool(args)).isError,undefined);

  await db.exec('reset role; update app.mcp_read_grants set expires_at=now()-interval \'1 second\'; set role anon;');
  assert.equal((await mc.callTool(args)).isError,true);
  const currentRefresh=(await exchange({...refreshBody,refresh_token:tokens.refresh_token}));
  assert.equal(currentRefresh.status,200);
  tokens=await currentRefresh.json();
  assert.equal((await mc.callTool(args)).isError,undefined);
  const revokeForm=await screen(cfg.issuer+'/api/mcp-oauth/revoke');
  assert.equal((await submit('revoke',revokeForm,unknownCode)).status,403);
  assert.equal((await submit('revoke',revokeForm,ownerCode)).status,200);
  assert.equal((await mc.callTool(args)).isError,true);
  assert.equal((await exchange({...refreshBody,refresh_token:tokens.refresh_token})).status,400);
});

test('OAuth clients: ChatGPT and Claude each get their own exact callback',()=>{
  const base={SDAY_MCP_AUTH_MODE:'board',SDAY_MCP_RESOURCE:'https://sday.example/api/mcp',SDAY_SUPABASE_URL:'https://database.example',
    SDAY_MCP_OAUTH_SERVER_KEY:key,SDAY_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic'};
  const chatgpt={SDAY_MCP_OAUTH_REDIRECT:'https://chatgpt.com/connector/oauth/example-flow',SDAY_MCP_OAUTH_CLIENT:'sday-chatgpt-client'};
  const both=boardSettings({...base,...chatgpt,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client'});
  assert.deepEqual(both.clients.map(c=>c.name),['ChatGPT','Claude']);
  assert.equal(both.clients[1].redirect,'https://claude.ai/api/mcp/auth_callback');
  assert.notEqual(both.clients[0].binding,both.clients[1].binding);
  // Existing ChatGPT-only settings keep the same client, callback and binding.
  const only=boardSettings({...base,...chatgpt});
  assert.equal(only.client,'sday-chatgpt-client');
  assert.equal(only.binding,both.clients[0].binding);
  // Claude alone is valid; nothing configured, a shared client id, or a foreign host is not.
  assert.equal(boardSettings({...base,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client'}).clients.length,1);
  assert.throws(()=>boardSettings(base));
  assert.throws(()=>boardSettings({...base,...chatgpt,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-chatgpt-client'}));
  assert.throws(()=>boardSettings({...base,SDAY_MCP_OAUTH_REDIRECT:'https://evil.example/connector/oauth/x',SDAY_MCP_OAUTH_CLIENT:'sday-chatgpt-client'}));
  // Gemini's callback is per connection: accepted only as the exact configured address, and never open to registration.
  const gemini='https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-3ee9f4411b053d286b84d704';
  const withGemini=boardSettings({...base,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client',
    SDAY_MCP_OAUTH_GEMINI_CLIENT:'sday-gemini-client',SDAY_MCP_OAUTH_GEMINI_REDIRECT:gemini});
  assert.deepEqual(withGemini.clients.map(c=>[c.name,c.open]),[['Claude',true],['Gemini',false]]);
  assert.equal(withGemini.clients[1].redirect,gemini);
  assert.throws(()=>boardSettings({...base,SDAY_MCP_OAUTH_GEMINI_CLIENT:'sday-gemini-client'}));
  assert.throws(()=>boardSettings({...base,SDAY_MCP_OAUTH_GEMINI_CLIENT:'sday-gemini-client',
    SDAY_MCP_OAUTH_GEMINI_REDIRECT:'https://oauth-redirect.googleusercontent.com/r/other-path'}));
  assert.throws(()=>boardSettings({...base,SDAY_MCP_OAUTH_GEMINI_CLIENT:'sday-gemini-client',
    SDAY_MCP_OAUTH_GEMINI_REDIRECT:'https://evil.example/r/user_bound_custom-mcp-3ee9f4411b053d286b84d704'}));

  // Muse is a third app with its own exact callback, client id and binding.
  const three=boardSettings({...base,...chatgpt,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client',SDAY_MCP_OAUTH_MUSE_CLIENT:'sday-muse-client'});
  assert.deepEqual(three.clients.map(c=>c.name),['ChatGPT','Claude','Muse']);
  assert.equal(three.clients[2].redirect,'https://agent.meta.ai/api/hatch/oauth/callback');
  assert.equal(new Set(three.clients.map(c=>c.binding)).size,3);
  assert.equal(boardSettings({...base,SDAY_MCP_OAUTH_MUSE_CLIENT:'sday-muse-client'}).clients.length,1);
  assert.throws(()=>boardSettings({...base,...chatgpt,SDAY_MCP_OAUTH_MUSE_CLIENT:'sday-chatgpt-client'}));
});


test('one OAuth server serves every board: each board connects, reads and disconnects on its own',async (t)=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema app;
    revoke all on schema app from public,anon,authenticated;
    create function app.hash_code(text) returns text language sql immutable set search_path='' as
    $$ select encode(pg_catalog.sha256(pg_catalog.convert_to(upper(regexp_replace(coalesce($1,''),'[^A-Za-z0-9]','','g')),'UTF8')),'hex') $$;
    create table app.boards(id uuid primary key,code_hash text not null);
    create table app.tasks(board_id uuid references app.boards, id text, title text, kind text, source text,
      due timestamptz, end_at timestamptz, all_day boolean not null default false, hidden boolean not null default false,
      location text, memo text, starred boolean not null default false, done boolean not null default false,
      subject text not null default '');
    insert into app.boards values ('${A}',app.hash_code('${ownerCode}')),('${B}',app.hash_code('${otherCode}'));
    insert into app.tasks values
     ('${A}','1','Manual test','exam','manual','2026-11-25 02:00Z',null,false,false),
     ('${A}','2','LMS test','assignment','canvas','2026-11-25 03:00Z',null,false,false),
     ('${B}','1','Other board test','exam','manual','2026-11-25 02:00Z',null,false,false);
  `);
  for(const name of ['20261125153000_mcp_read_events.sql','20261125154000_mcp_board_oauth.sql','20261216120000_mcp_oauth_multi_board.sql','20261216150000_mcp_read_details.sql','20261216170000_mcp_event_subject.sql']){
    await db.exec(await readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8'));
  }
  await db.query("insert into app.mcp_oauth_server values (decode($1,'hex'))",[hash(key)]);

  const hex=c=>c.repeat(64), challenge='C'.repeat(43);
  const oauth=async (op,p,server=key)=>(await db.query('select public.dday_mcp_oauth($1,$2,$3) as ok',[server,op,JSON.stringify(p)])).rows[0].ok;
  const titles=async token=>(await db.query("select public.dday_mcp_list_events($1,'2026-11-25','2026-11-26','all') as r",[token])).rows[0].r.events.map(e=>e.title);
  const readFails=token=>assert.rejects(titles(token),e=>e.code==='42501');
  // Connect one app to one board: approve with the board code, then exchange the code.
  const connect=async (code,binding,seed,access,refresh)=>{
    const proof=hex(seed);
    assert.equal(await oauth('approve',{board_code:code,rid:proof,code:proof,binding,challenge}),true);
    return oauth('exchange',{proof,binding,challenge,access:hash(access),refresh:hash(refresh)});
  };
  const bindOne=hex('1'), bindTwo=hex('2');
  const tokenA='a'.repeat(64), tokenB='b'.repeat(64), tokenB2='e'.repeat(64), tokenB3='f'.repeat(64);

  // Only the OAuth server may call it; an unknown board code never connects.
  assert.equal(await oauth('approve',{board_code:ownerCode,rid:hex('3'),code:hex('4'),binding:bindOne,challenge},hex('9')),false);
  assert.equal(await oauth('approve',{board_code:unknownCode,rid:hex('3'),code:hex('4'),binding:bindOne,challenge}),false);

  // Two boards, each with its own code, read only their own events.
  assert.equal(await connect(ownerCode,bindOne,'5',tokenA,'c'.repeat(64)),true);
  assert.equal(await connect(otherCode,bindOne,'6',tokenB,'d'.repeat(64)),true);
  assert.deepEqual(await titles(tokenA),['Manual test','LMS test']);
  assert.deepEqual(await titles(tokenB),['Other board test']);

  // Disconnecting one board leaves the other connected.
  assert.equal(await oauth('revoke',{board_code:unknownCode}),false);
  assert.equal(await oauth('revoke',{board_code:ownerCode}),true);
  await readFails(tokenA);
  assert.deepEqual(await titles(tokenB),['Other board test']);

  // Refresh follows the refresh token to its own board and retires the old access token.
  assert.equal(await oauth('refresh',{proof:hash('d'.repeat(64)),binding:bindOne,access:hash(tokenB2),refresh:hash('9'.repeat(64))}),true);
  await readFails(tokenB);
  assert.deepEqual(await titles(tokenB2),['Other board test']);
  // A refresh token is bound to its app and cannot be replayed once used.
  assert.equal(await oauth('refresh',{proof:hash('d'.repeat(64)),binding:bindOne,access:hash(tokenB3),refresh:hash('8'.repeat(64))}),false);
  assert.equal(await oauth('refresh',{proof:hash('9'.repeat(64)),binding:bindTwo,access:hash(tokenB3),refresh:hash('8'.repeat(64))}),false);

  // A second app on the same board connects without disconnecting the first.
  assert.equal(await connect(otherCode,bindTwo,'7',tokenB3,'7'.repeat(64)),true);
  assert.deepEqual(await titles(tokenB2),['Other board test']);
  assert.deepEqual(await titles(tokenB3),['Other board test']);
  assert.equal(await oauth('revoke',{board_code:otherCode}),true);
  await readFails(tokenB2);
  await readFails(tokenB3);
});


test('dynamic client registration: only Claude, only its exact callback, always the fixed client id',async (ctx)=>{
  const base={SDAY_MCP_AUTH_MODE:'board',SDAY_MCP_RESOURCE:'https://sday.example/api/mcp',SDAY_SUPABASE_URL:'https://database.example',
    SDAY_MCP_OAUTH_SERVER_KEY:key,SDAY_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic'};
  const cfg=boardSettings({...base,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client'});
  const call=async (config,method,body,type='application/json')=>{
    const out={};
    const res={setHeader(){},writeHead(status){out.status=status;return this;},end(text){out.body=text;}};
    const path='/api/mcp-oauth/register';
    await createOauthHandler(config,async()=>false)({method,url:path,headers:{host:new URL(config.issuer).host,'content-type':type},body},res,path);
    return out;
  };
  const callback='https://claude.ai/api/mcp/auth_callback';
  assert.equal(oauthMetadata(cfg).registration_endpoint,cfg.issuer+'/api/mcp-oauth/register');

  const ok=await call(cfg,'POST',{client_name:'Claude',redirect_uris:[callback],token_endpoint_auth_method:'client_secret_post',scope:'other'});
  assert.equal(ok.status,201);
  const registered=JSON.parse(ok.body);
  assert.equal(registered.client_id,'sday-claude-client');
  assert.deepEqual(registered.redirect_uris,[callback]);
  assert.equal(registered.token_endpoint_auth_method,'none');
  assert.equal(registered.scope,'sday:read');
  assert.equal(registered.client_secret,undefined);
  // The same call also works with a raw JSON string body.
  assert.equal((await call(cfg,'POST',JSON.stringify({redirect_uris:[callback]}))).status,201);

  // Any other callback, alone or mixed in, is refused. So is a missing or malformed request.
  for(const body of [{redirect_uris:['https://evil.example/cb']},{redirect_uris:[callback,'https://evil.example/cb']},
    {redirect_uris:['https://chatgpt.com/connector/oauth/example-flow']},{redirect_uris:[]},{redirect_uris:callback},{}]){
    const refused=await call(cfg,'POST',body);
    assert.equal(refused.status,400);
    assert.equal(JSON.parse(refused.body).error,'invalid_redirect_uri');
  }
  // A refused callback is logged by protocol, host and path only; nothing else from the request.
  const logged=[];
  const warn=ctx.mock.method(console,'warn',(...line)=>{logged.push(line.join(' '));});
  try {
    await call(cfg,'POST',{client_name:'Muse',redirect_uris:['https://muse.example/oauth/cb/abc123?code=SECRET-CODE&state=SECRET-STATE#frag']});
    await call(cfg,'POST',{redirect_uris:['https://user:SECRET-PASS@muse.example/cb']});
    await call(cfg,'POST',{redirect_uris:'not a list'});
  } finally { warn.mock.restore(); }
  assert.equal(logged.length,3);
  assert.match(logged[0],/"reason":"callback_not_allowed"/);
  assert.match(logged[0],/https:\/\/muse\.example\/oauth\/cb\/abc123/);
  assert.match(logged[2],/not_a_list/);
  assert.doesNotMatch(logged.join('\n'),/SECRET|frag|Muse|code=|state=/);
  assert.equal((await call(cfg,'POST','not json')).status,400);
  assert.equal((await call(cfg,'POST',{redirect_uris:[callback]},'text/plain')).status,400);
  assert.equal((await call(cfg,'GET')).status,405);

  // ChatGPT is registrable only through its fixed platform callback, and each app gets its own client id.
  const platform='https://chatgpt.com/connector_platform_oauth_redirect';
  const both=boardSettings({...base,SDAY_MCP_OAUTH_REDIRECT:platform,SDAY_MCP_OAUTH_CLIENT:'sday-chatgpt-client',
    SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client'});
  assert.equal(oauthMetadata(both).registration_endpoint,both.issuer+'/api/mcp-oauth/register');
  const viaChatgpt=await call(both,'POST',{redirect_uris:[platform]});
  assert.equal(viaChatgpt.status,201);
  assert.equal(JSON.parse(viaChatgpt.body).client_id,'sday-chatgpt-client');
  assert.equal(JSON.parse((await call(both,'POST',{redirect_uris:[callback]})).body).client_id,'sday-claude-client');
  assert.equal((await call(both,'POST',{redirect_uris:[platform,callback]})).status,400);
  assert.equal((await call(both,'POST',{redirect_uris:['https://chatgpt.com/connector/oauth/example-flow']})).status,400);

  // A configured Gemini callback is still not registrable: anyone could aim an approval at a callback of their own.
  const geminiCfg=boardSettings({...base,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client',
    SDAY_MCP_OAUTH_GEMINI_CLIENT:'sday-gemini-client',
    SDAY_MCP_OAUTH_GEMINI_REDIRECT:'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-3ee9f4411b053d286b84d704'});
  assert.equal((await call(geminiCfg,'POST',{redirect_uris:['https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-3ee9f4411b053d286b84d704']})).status,400);
  assert.equal((await call(geminiCfg,'POST',{redirect_uris:['https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-aaaaaaaaaaaaaaaa']})).status,400);

  // Muse registers through its own fixed callback; a callback from another app mixed in is refused.
  const museCallback='https://agent.meta.ai/api/hatch/oauth/callback';
  const withMuse=boardSettings({...base,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client',SDAY_MCP_OAUTH_MUSE_CLIENT:'sday-muse-client'});
  const viaMuse=await call(withMuse,'POST',{redirect_uris:[museCallback]});
  assert.equal(viaMuse.status,201);
  assert.equal(JSON.parse(viaMuse.body).client_id,'sday-muse-client');
  assert.equal(JSON.parse((await call(withMuse,'POST',{redirect_uris:[callback]})).body).client_id,'sday-claude-client');
  assert.equal((await call(withMuse,'POST',{redirect_uris:[museCallback,callback]})).status,400);
  assert.equal((await call(withMuse,'POST',{redirect_uris:['https://agent.meta.ai/other/callback']})).status,400);
  assert.equal((await call(withMuse,'POST',{redirect_uris:['http://agent.meta.ai/api/hatch/oauth/callback']})).status,400);

  // Without any fixed-callback client there is nothing to register and nothing advertised.
  const chatgptOnly=boardSettings({...base,SDAY_MCP_OAUTH_REDIRECT:'https://chatgpt.com/connector/oauth/example-flow',SDAY_MCP_OAUTH_CLIENT:'sday-chatgpt-client'});
  assert.equal(oauthMetadata(chatgptOnly).registration_endpoint,undefined);
  assert.equal((await call(chatgptOnly,'POST',{redirect_uris:['https://chatgpt.com/connector/oauth/example-flow']})).status,404);
});

test('details (location, memo, starred, done) are off by default and on only for a connection that asked',async (t)=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const longMemo='m'.repeat(600);
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema app;
    revoke all on schema app from public,anon,authenticated;
    create function app.hash_code(text) returns text language sql immutable set search_path='' as
    $$ select encode(pg_catalog.sha256(pg_catalog.convert_to(upper(regexp_replace(coalesce($1,''),'[^A-Za-z0-9]','','g')),'UTF8')),'hex') $$;
    create table app.boards(id uuid primary key,code_hash text not null);
    create table app.tasks(board_id uuid references app.boards, id text, title text, kind text, source text,
      due timestamptz, end_at timestamptz, all_day boolean not null default false, hidden boolean not null default false,
      location text, memo text, starred boolean not null default false, done boolean not null default false,
      subject text not null default '');
    insert into app.boards values ('${A}',app.hash_code('${ownerCode}')),('${B}',app.hash_code('${otherCode}'));
    insert into app.tasks values
     ('${A}','1','Manual test','exam','manual','2026-11-25 02:00Z',null,false,false,'Hall 1','short memo',false,false),
     ('${B}','1','Other board test','exam','manual','2026-11-25 02:00Z',null,false,false,'Room 101','${longMemo}',true,true);
  `);
  for(const name of ['20261125153000_mcp_read_events.sql','20261125154000_mcp_board_oauth.sql','20261216120000_mcp_oauth_multi_board.sql','20261216150000_mcp_read_details.sql','20261216170000_mcp_event_subject.sql']){
    await db.exec(await readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8'));
  }
  await db.query("insert into app.mcp_oauth_server values (decode($1,'hex'))",[hash(key)]);

  const hex=c=>c.repeat(64), challenge='C'.repeat(43);
  const oauth=async (op,p)=>(await db.query('select public.dday_mcp_oauth($1,$2,$3) as ok',[key,op,JSON.stringify(p)])).rows[0].ok;
  const events=async token=>(await db.query("select public.dday_mcp_list_events($1,'2026-11-25','2026-11-26','all') as r",[token])).rows[0].r.events;
  const connect=async (code,binding,seed,token,refreshToken,details)=>{
    assert.equal(await oauth('approve',{board_code:code,rid:hex(seed),code:hex(seed),binding,challenge,details}),true);
    return oauth('exchange',{proof:hex(seed),binding,challenge,access:hash(token),refresh:hash(refreshToken)});
  };
  const one=hex('1'), two=hex('2');
  const tA='a'.repeat(64), tB1='b'.repeat(64), tB2='e'.repeat(64), tB1b='f'.repeat(64), tB1c='9'.repeat(64);
  const keys=list=>Object.keys(list[0]).sort().join(',');
  const base='all_day,date,end_at,kind,source,start_or_due_at,subject,title';

  await db.exec("update app.tasks set subject='운영체제' where board_id='" + A + "'");
  // Without the tick, a connection returns only title, subject, date and time.
  assert.equal(await connect(ownerCode,one,'5',tA,'c'.repeat(64)),true);
  assert.equal(keys(await events(tA)),base);
  assert.equal((await events(tA))[0].subject,'운영체제');
  // Another board's connection with the tick gets its own details, memo cut at 500 characters.
  assert.equal(await connect(otherCode,one,'6',tB1,'d'.repeat(64),true),true);
  const [detailed]=await events(tB1);
  assert.equal(detailed.location,'Room 101');
  assert.equal(detailed.memo,'m'.repeat(500));
  assert.equal(detailed.memo_truncated,true);
  assert.equal(detailed.starred,true);
  assert.equal(detailed.done,true);
  // The choice is per app: a second app on the same board, approved without the tick, stays basic.
  assert.equal(await connect(otherCode,two,'7',tB2,'7'.repeat(64)),true);
  assert.equal(keys(await events(tB2)),base);
  assert.equal(detailed.title,'Other board test');
  assert.equal(detailed.subject,null);        // no subject set: null, not an empty string
  // A short memo is not marked truncated, and null fields stay null.
  assert.equal(await connect(ownerCode,two,'8',tA.replace(/a/g,'1'),'8'.repeat(64),true),true);
  const [short]=await events(tA.replace(/a/g,'1'));
  assert.equal(short.memo,'short memo');
  assert.equal(short.memo_truncated,false);
  // Anything but an explicit true leaves details off.
  assert.equal(await connect(otherCode,hex('3'),'4',tB1c,'4'.repeat(64),'yes'),true);
  assert.equal(keys(await events(tB1c)),base);

  // Refreshing keeps each connection's own choice.
  assert.equal(await oauth('refresh',{proof:hash('d'.repeat(64)),binding:one,access:hash(tB1b),refresh:hash('2'.repeat(64))}),true);
  assert.equal((await events(tB1b))[0].location,'Room 101');
  assert.equal(await oauth('refresh',{proof:hash('7'.repeat(64)),binding:two,access:hash('0'.repeat(64)),refresh:hash('3'.repeat(64))}),true);
  assert.equal(keys(await events('0'.repeat(64))),base);
  // Approving the same app again without the tick turns details off for it.
  assert.equal(await connect(otherCode,one,'1',tB1,'5'.repeat(64)),true);
  assert.equal(keys(await events(tB1)),base);
});

test('approval screen offers details as an unchecked opt-in and passes the choice on',async ()=>{
  const base={SDAY_MCP_AUTH_MODE:'board',SDAY_MCP_RESOURCE:'https://sday.example/api/mcp',SDAY_SUPABASE_URL:'https://database.example',
    SDAY_MCP_OAUTH_SERVER_KEY:key,SDAY_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic'};
  const cfg=boardSettings({...base,SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client'});
  const calls=[];
  const handler=createOauthHandler(cfg,async (op,p)=>{calls.push({op,p});return true;});
  const run=async (method,path,{query='',headers={},body}={})=>{
    const out={headers:{}};
    const res={setHeader(k,v){out.headers[k]=v;},writeHead(status,h){out.status=status;Object.assign(out.headers,h);return this;},end(text){out.body=text;}};
    await handler({method,url:path+query,headers:{host:new URL(cfg.issuer).host,...headers},body},res,path);
    return out;
  };
  const query='?'+new URLSearchParams({response_type:'code',client_id:'sday-claude-client',
    redirect_uri:'https://claude.ai/api/mcp/auth_callback',resource:cfg.resource,
    code_challenge:'A'.repeat(43),code_challenge_method:'S256',state:'client-state'});
  const approve=async details=>{
    const screen=await run('GET','/api/mcp-oauth/authorize',{query});
    assert.equal(screen.status,200);
    assert.match(screen.body,/<input type="checkbox" name="details" value="1">/);
    assert.doesNotMatch(screen.body,/checked/);
    assert.doesNotMatch(screen.body,/메모 · 링크/);
    const ticket=/name="ticket" value="([^"]+)"/.exec(screen.body)[1];
    const cookie=screen.headers['Set-Cookie'].split(';')[0];
    const form={ticket,board_code:ownerCode,...(details===undefined?{}:{details})};
    const done=await run('POST','/api/mcp-oauth/authorize',{headers:{origin:cfg.issuer,cookie,'content-type':'application/x-www-form-urlencoded'},body:form});
    assert.equal(done.status,303);
    return calls.at(-1);
  };
  assert.deepEqual([(await approve('1')).op,calls.at(-1).p.details],['approve',true]);
  assert.equal((await approve()).p.details,false);
  assert.equal((await approve('2')).p.details,false);
  // Disconnecting offers no such option.
  const revoke=await run('GET','/api/mcp-oauth/revoke');
  assert.equal(revoke.status,200);
  assert.doesNotMatch(revoke.body,/name="details"/);
});


test('mcp-config shows the server address and public client ids, never keys',()=>{
  const env={SDAY_MCP_AUTH_MODE:'board',SDAY_MCP_RESOURCE:'https://sday.example/api/mcp',SDAY_SUPABASE_URL:'https://database.example',
    SDAY_MCP_OAUTH_SERVER_KEY:key,SDAY_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',
    SDAY_MCP_OAUTH_CLAUDE_CLIENT:'sday-claude-client',SDAY_MCP_OAUTH_MUSE_CLIENT:'sday-muse-client'};
  const call=method=>{
    const out={};
    mcpConfig({method},{writeHead(status,h){out.status=status;out.headers=h;return this;},end(text){out.body=text;}});
    return out;
  };
  const keep={};
  for(const k of Object.keys(env)) keep[k]=process.env[k];
  Object.assign(process.env,env);
  try {
    const ok=call('GET');
    assert.equal(ok.status,200);
    const body=JSON.parse(ok.body);
    assert.equal(body.resource,'https://sday.example/api/mcp');
    assert.deepEqual(body.clients.map(c=>[c.name,c.client]),[['Claude','sday-claude-client'],['Muse','sday-muse-client']]);
    assert.doesNotMatch(ok.body,new RegExp(key));
    assert.doesNotMatch(ok.body,/sb_publishable|database\.example|callback|redirect/);
    assert.equal(call('POST').status,405);
    process.env.SDAY_MCP_AUTH_MODE='jwt';
    assert.equal(call('GET').status,404);
  } finally {
    for(const k of Object.keys(env)) { if(keep[k]===undefined) delete process.env[k]; else process.env[k]=keep[k]; }
  }
});

test('account recovery: Google and Kakao can both be linked to a board, either one lists and recovers it, unlinking is per provider',async (t)=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const U1='aaaaaaaa-0000-0000-0000-000000000001', U2='aaaaaaaa-0000-0000-0000-000000000002', U3='aaaaaaaa-0000-0000-0000-000000000003';
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema extensions;
    create function extensions.gen_random_bytes(n int) returns bytea language sql volatile as
      $$ select decode(substr(md5(random()::text||clock_timestamp()::text)||md5(random()::text||clock_timestamp()::text),1,n*2),'hex') $$;
    create schema auth;
    create table auth.users(id uuid primary key);
    create table auth.identities(user_id uuid references auth.users on delete cascade, provider text, last_sign_in_at timestamptz default now(), created_at timestamptz default now());
    insert into auth.users values ('${U1}'),('${U2}'),('${U3}');
    insert into auth.identities(user_id,provider) values ('${U1}','google'),('${U2}','kakao'),('${U3}','google');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
    create schema app;
    revoke all on schema app from public,anon,authenticated;
    create function app.hash_code(text) returns text language sql immutable set search_path='' as
    $$ select encode(pg_catalog.sha256(pg_catalog.convert_to(upper(regexp_replace(coalesce($1,''),'[^A-Za-z0-9]','','g')),'UTF8')),'hex') $$;
    create table app.boards(id uuid primary key default gen_random_uuid(),code_hash text not null unique,owner_id uuid,created_at timestamptz not null default now());
    create table app.tasks(board_id uuid references app.boards, id text, updated_at timestamptz not null default now());
    create table app.study_profiles(board_id uuid references app.boards, nickname text);
    create function app.board_for(p_code text) returns uuid language plpgsql stable set search_path='' as $$
      declare v_id uuid;
      begin
        select id into v_id from app.boards where code_hash = app.hash_code(p_code);
        if v_id is null then raise exception 'invalid_code' using errcode='P0001'; end if;
        return v_id;
      end $$;
    insert into app.boards(id,code_hash) values ('${A}',app.hash_code('${ownerCode}')),('${B}',app.hash_code('${otherCode}'));
    insert into app.tasks(board_id,id) values ('${A}','1'),('${A}','2'),('${B}','1');
    insert into app.study_profiles values ('${A}','뱅');
  `);
  const sql=name=>readFile(new URL(`../supabase/migrations/${name}`,import.meta.url),'utf8');
  await db.exec(await sql('20261216200000_account_recovery.sql'));
  await db.exec(await sql('20261219100000_account_forget.sql'));
  // A board linked before providers existed (owner_id only) is carried over by the providers migration.
  await db.exec(`update app.boards set owner_id='${U1}' where id='${A}'`);
  await db.exec(await sql('20261219120000_account_providers.sql'));
  await db.exec(await sql('20261219140000_account_same_user.sql'));
  const as=uid=>db.query("select set_config('test.uid',$1,false)",[uid]);
  const one=async (sql,args=[])=>(await db.query(sql,args)).rows[0];
  const users=async()=>(await db.query('select id from auth.users order by id')).rows.map(r=>r.id);
  const state=async code=>(await one('select public.dday_account_state($1) as r',[code])).r;
  assert.deepEqual(await state(ownerCode),{linked:true,providers:['google']});
  assert.deepEqual(await state(otherCode),{linked:false,providers:[]});

  // Linking needs a signed-in account and the board's code; the sign-in kind is read from the account itself.
  await as('');
  await assert.rejects(db.query('select public.dday_account_link($1)',[otherCode]),/not_signed_in/);
  await as(U1);
  await assert.rejects(db.query('select public.dday_account_link($1)',[unknownCode]),/invalid_code/);
  assert.deepEqual((await one('select public.dday_account_link($1) as r',[otherCode])).r,{linked:true,provider:'google'});
  assert.deepEqual(await state(otherCode),{linked:true,providers:['google']});

  // One Google and one Kakao account per board: a second Google account is refused, a Kakao one is welcome.
  await as(U3);
  await assert.rejects(db.query('select public.dday_account_link($1)',[ownerCode]),/board_owned/);
  await as(U2);
  assert.deepEqual((await one('select public.dday_account_link($1) as r',[ownerCode])).r,{linked:true,provider:'kakao'});
  assert.deepEqual(await state(ownerCode),{linked:true,providers:['google','kakao']});

  // Each account sees its own boards.
  const ids=async()=>(await one('select public.dday_account_boards() as r')).r.map(b=>b.id);
  await as(U1);
  const listed=(await one('select public.dday_account_boards() as r')).r;
  // Both boards are created in one statement here (same created_at), so compare without relying on their order.
  assert.deepEqual(listed.map(b=>[b.id,b.tasks,b.nickname]).sort((x,y)=>x[0]<y[0]?-1:1),[[A,2,'뱅'],[B,1,null]]);
  await as(U2);
  assert.deepEqual(await ids(),[A]);
  await as(U3);
  assert.deepEqual(await ids(),[]);

  // Recovery makes a new code once (either linked account can do it); the old code stops working; strangers cannot.
  await assert.rejects(db.query('select public.dday_account_recover($1)',[A]),/not_owner/);
  await as(U2);
  const fresh=(await one('select public.dday_account_recover($1) as r',[A])).r;
  assert.match(fresh,/^[A-HJ-NP-Z2-9]{5}(-[A-HJ-NP-Z2-9]{5}){3}$/);
  await assert.rejects(db.query('select app.board_for($1)',[ownerCode]),/invalid_code/);
  assert.equal((await one('select app.board_for($1) as r',[fresh])).r,A);

  // Unlinking by board code (no sign-in) is per provider. An account record goes away with its last board.
  await assert.rejects(db.query('select public.dday_account_unlink($1,$2)',[fresh,'evil']),/unsupported_provider/);
  assert.deepEqual((await one('select public.dday_account_unlink($1,$2) as r',[fresh,'google'])).r,{linked:true,providers:['kakao']});
  assert.deepEqual(await users(),[U1,U2,U3]);                       // U1 still has board B
  assert.deepEqual((await one('select public.dday_account_unlink($1,$2) as r',[fresh,'kakao'])).r,{linked:false,providers:[]});
  assert.deepEqual(await users(),[U1,U3]);                           // U2 had only board A

  // A sign-in that never linked is forgotten; one with a board is kept.
  await as(U3);
  assert.deepEqual((await one('select public.dday_account_forget() as r')).r,{forgotten:true});
  assert.deepEqual(await users(),[U1]);
  await as(U1);
  assert.deepEqual((await one('select public.dday_account_forget() as r')).r,{forgotten:false});
  assert.deepEqual((await one('select public.dday_account_unlink($1) as r',[otherCode])).r,{linked:false,providers:[]});   // no provider = all
  assert.deepEqual(await users(),[]);
  assert.equal((await one('select count(*)::int as n from app.boards')).n,2);

  // One person whose Google and Kakao sign-ins Supabase merged into a single user: both kinds still link, and the user is kept until the last one is removed.
  const U4='aaaaaaaa-0000-0000-0000-000000000004';
  await db.exec(`insert into auth.users values ('${U4}'); insert into auth.identities(user_id,provider,last_sign_in_at) values ('${U4}','google',now()-interval '1 hour')`);
  await as(U4);
  assert.deepEqual((await one('select public.dday_account_link($1) as r',[otherCode])).r,{linked:true,provider:'google'});
  await db.exec(`insert into auth.identities(user_id,provider) values ('${U4}','kakao')`);
  assert.deepEqual((await one('select public.dday_account_link($1) as r',[otherCode])).r,{linked:true,provider:'kakao'});
  assert.deepEqual(await state(otherCode),{linked:true,providers:['google','kakao']});
  await one('select public.dday_account_unlink($1,$2)',[otherCode,'google']);
  assert.deepEqual(await users(),[U4]);
  await one('select public.dday_account_unlink($1,$2)',[otherCode,'kakao']);
  assert.deepEqual(await users(),[]);

  await as('');
  await assert.rejects(db.query('select public.dday_account_forget()'),/not_signed_in/);
});

test('Google/Kakao sign-in: PKCE challenge, the verifier lives only until the return, errors are not exchanged',async ()=>{
  const store=new Map();
  const saved={sessionStorage:globalThis.sessionStorage,location:globalThis.location,history:globalThis.history,fetch:globalThis.fetch};
  let went;
  globalThis.sessionStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)};
  globalThis.location={origin:'https://sday.example',pathname:'/',hash:'',search:'',assign:u=>{went=u;}};
  globalThis.history={replaceState(){}};
  try {
    const account=await import('../assets/js/account.js');
    await account.startLogin('google','link');
    const url=new URL(went);
    assert.equal(url.origin+url.pathname,'https://azwiggxcvmeppkfvdbln.supabase.co/auth/v1/authorize');
    assert.equal(url.searchParams.get('provider'),'google');
    assert.equal(url.searchParams.get('redirect_to'),'https://sday.example');
    assert.equal(url.searchParams.get('code_challenge_method'),'s256');
    const {verifier,purpose}=JSON.parse(store.get('sday.auth'));
    assert.equal(purpose,'link');
    assert.equal(verifier.length,64);
    assert.equal(url.searchParams.get('code_challenge'),createHash('sha256').update(verifier).digest('base64url'));
    // Kakao uses the same flow; an unknown provider never leaves the page. Put the Google attempt back afterwards.
    const firstAttempt=store.get('sday.auth');
    await account.startLogin('kakao','recover');
    assert.equal(new URL(went).searchParams.get('provider'),'kakao');
    went=undefined;
    await assert.rejects(account.startLogin('evil','link'),/unknown_provider/);
    assert.equal(went,undefined);
    store.set('sday.auth',firstAttempt);

    // Coming back with a code: exchange it with the stored verifier, then forget the verifier.
    globalThis.location={...globalThis.location,search:'?code=abc123'};
    let sent;
    globalThis.fetch=async (u,init)=>{ sent={u:String(u),body:JSON.parse(init.body)}; return Response.json({access_token:'tok',user:{email:'a@example.com'}}); };
    assert.deepEqual(await account.finishLogin(),{purpose:'link',token:'tok',email:'a@example.com'});
    assert.match(sent.u,/auth\/v1\/token\?grant_type=pkce$/);
    assert.deepEqual(sent.body,{auth_code:'abc123',code_verifier:verifier});
    assert.equal(store.has('sday.auth'),false);
    // A return this browser did not start is ignored (no stored verifier).
    assert.equal(await account.finishLogin(),null);

    // An error from Google is reported and nothing is exchanged.
    store.set('sday.auth',JSON.stringify({verifier:'v',purpose:'link',at:Date.now()}));
    globalThis.location={...globalThis.location,search:'?error=access_denied&error_description=denied'};
    sent=undefined;
    assert.deepEqual(await account.finishLogin(),{error:'denied'});
    assert.equal(sent,undefined);
    // An old attempt expires.
    store.set('sday.auth',JSON.stringify({verifier:'v',purpose:'recover',at:Date.now()-11*60*1000}));
    globalThis.location={...globalThis.location,search:'?code=late'};
    assert.deepEqual(await account.finishLogin(),{error:'expired'});
    assert.equal(sent,undefined);
  } finally { Object.assign(globalThis,saved); }
});
