import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const readScope = 'sday:read';
export const ACCESS_SECONDS = 900;
const ttl = 600;
const maxStateBytes = 4096;
const maxTicketChars = 10000;
const maxFormChars = 12000;
const hex = /^[0-9a-f]{64}$/;
const pkce = /^[A-Za-z0-9_-]{43}$/;
const verifier = /^[A-Za-z0-9._~-]{43,128}$/;
const digest = v => createHash('sha256').update(v).digest('hex');
const random = () => randomBytes(32).toString('hex');
const enc = (text) => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const noRepeats = (p, names) => names.every(k => p.getAll(k).length <= 1);
const exact = (p, names) => noRepeats(p, names) && [...p.keys()].every(k => names.includes(k));
const content = 'application/x-www-form-urlencoded';

function https(value) {
  const u = new URL(value);
  if (u.protocol!=='https:' || u.username || u.password || u.search || u.hash) throw new Error('Invalid OAuth URL');
  return u;
}

const clientId = /^[A-Za-z0-9._~-]{8,128}$/;

// Each connecting app has its own fixed client id and one exact callback. The code
// accepts only these hosts, so a mistaken setting can never open an arbitrary
// redirect. ChatGPT shows a per-connection callback, so its address comes from the
// settings; Claude uses one fixed callback, so only its client id is a setting.
// `fixed` is the one callback the app uses for every user. A client configured with exactly
// that callback is open to dynamic registration; ChatGPT's per-connection callbacks are not.
const providers = {
  chatgpt: { name:'ChatGPT', origin:'https://chatgpt.com', fixed:'/connector_platform_oauth_redirect',
    path: p => p==='/connector_platform_oauth_redirect' || /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(p) },
  claude: { name:'Claude', origin:'https://claude.ai', fixed:'/api/mcp/auth_callback', path: p => p==='/api/mcp/auth_callback' },
  // Gemini의 콜백은 연결마다 다른 주소(user_bound_custom-mcp-…)라서 고정 콜백이 아니다 → 공개 등록 대상이 아니고, 설정에 적은 정확히 그 주소만 허용(소유자 본인 연결)
  gemini: { name:'Gemini', origin:'https://oauth-redirect.googleusercontent.com', fixed:null,
    path: p => /^\/r\/user_bound_custom-mcp-[0-9a-f]{8,64}$/.test(p) },
  muse: { name:'Muse', origin:'https://agent.meta.ai', fixed:'/api/hatch/oauth/callback', path: p => p==='/api/hatch/oauth/callback' },
};

function oauthClient(kind, client, redirectValue, resource) {
  const provider = providers[kind];
  const redirect = https(redirectValue);
  if (!clientId.test(client??'') || redirect.origin!==provider.origin || !provider.path(redirect.pathname))
    throw new Error('Use exact '+provider.name+' callback');
  return { kind, name:provider.name, client, redirect:redirect.href, origin:redirect.origin, open:redirect.pathname===provider.fixed,
    binding: digest(JSON.stringify([client,redirect.href,resource.href])) };
}

export function boardSettings(env) {
  const resource = https(env.SDAY_MCP_RESOURCE);
  const db = https(env.SDAY_SUPABASE_URL);
  const key = env.SDAY_MCP_OAUTH_SERVER_KEY;
  const publishable = env.SDAY_SUPABASE_PUBLISHABLE_KEY;
  if (resource.pathname!=='/api/mcp' || db.pathname!=='/' || !hex.test(key??'') ||
      !publishable?.startsWith('sb_publishable_')) throw new Error('Missing OAuth settings');
  const clients = [];
  if (env.SDAY_MCP_OAUTH_CLIENT || env.SDAY_MCP_OAUTH_REDIRECT)
    clients.push(oauthClient('chatgpt', env.SDAY_MCP_OAUTH_CLIENT, env.SDAY_MCP_OAUTH_REDIRECT, resource));
  if (env.SDAY_MCP_OAUTH_CLAUDE_CLIENT)
    clients.push(oauthClient('claude', env.SDAY_MCP_OAUTH_CLAUDE_CLIENT, 'https://claude.ai/api/mcp/auth_callback', resource));
  if (env.SDAY_MCP_OAUTH_GEMINI_CLIENT || env.SDAY_MCP_OAUTH_GEMINI_REDIRECT)
    clients.push(oauthClient('gemini', env.SDAY_MCP_OAUTH_GEMINI_CLIENT, env.SDAY_MCP_OAUTH_GEMINI_REDIRECT, resource));
  if (env.SDAY_MCP_OAUTH_MUSE_CLIENT)
    clients.push(oauthClient('muse', env.SDAY_MCP_OAUTH_MUSE_CLIENT, 'https://agent.meta.ai/api/hatch/oauth/callback', resource));
  if (!clients.length || new Set(clients.map(c => c.client)).size !== clients.length) throw new Error('Missing OAuth settings');
  // The first client also appears as top-level client/redirect/binding for existing callers.
  const [first] = clients;
  return { resource:resource.href, issuer:resource.origin, db, database:db, redirect:first.redirect, client:first.client,
    clients, serverKey:key, supabaseKey:publishable, binding:first.binding, mode:'board' };
}

export function oauthMetadata(cfg) {
  return {
    issuer: cfg.issuer,
    authorization_endpoint: cfg.issuer+'/api/mcp-oauth/authorize',
    token_endpoint: cfg.issuer+'/api/mcp-oauth/token',
    authorization_response_iss_parameter_supported: true,
    response_types_supported:['code'], response_modes_supported:['query'],
    grant_types_supported:['authorization_code','refresh_token'],
    token_endpoint_auth_methods_supported:['none'],
    code_challenge_methods_supported:['S256'], scopes_supported:[readScope],
    // Open registration is offered only for apps whose callback is one fixed address.
    ...(cfg.clients.some(c => c.open) ? { registration_endpoint: cfg.issuer+'/api/mcp-oauth/register' } : {}),
  };
}

function sign(cfg, value) {
  return createHmac('sha256',Buffer.from(cfg.serverKey,'hex')).update('sday-consent-v1\0').update(value).digest();
}
function seal(cfg, data) {
  const payload = Buffer.from(JSON.stringify({ ...data, deadline: Math.floor(Date.now()/1000)+ttl })).toString('base64url');
  return payload+'.'+sign(cfg,payload).toString('base64url');
}
function unseal(cfg, token) {
  if (typeof token!=='string' || token.length>maxTicketChars || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [payload, signature] = token.split('.');
  if (!timingSafeEqual(sign(cfg,payload),Buffer.from(signature,'base64url'))) return null;
  const value = JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
  return cfg.clients.some(c => c.binding === value.binding) && hex.test(value.rid ?? '') && hex.test(value.browserProof ?? '') && hex.test(value.formProof ?? '') ? value : null;
}

async function form(req) {
  if (req.headers['content-type']?.split(';')[0].trim()!==content) return null;
  if (req.body && typeof req.body==='object' && !Buffer.isBuffer(req.body)) {
    if (Object.keys(req.body).length>12 || Object.values(req.body).some(x=>typeof x!=='string'||x.length>maxTicketChars)) return null;
    return new URLSearchParams(req.body);
  }
  let body = req.body==null ? '' : String(req.body);
  if (req.body==null) for await (const part of req) {
    body += part;
    if (body.length>maxFormChars) return null;
  }
  return body.length<=maxFormChars ? new URLSearchParams(body) : null;
}

const maxJsonChars = 4096;

// A refused registration leaves one diagnostic line: the reason and where each requested callback
// pointed (protocol, host and path only). No query, fragment, credentials, request body, code,
// token or board code is ever logged, and every value is cut down to printable ASCII.
const logSafe = v => String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, 120);
function callbackNote(uris) {
  if (!Array.isArray(uris)) return ['not_a_list'];
  return uris.slice(0, 4).map(u => {
    try { const x = new URL(String(u)); return logSafe(x.protocol + '//' + x.host + x.pathname); } catch { return 'unparsable'; }
  });
}
function logRefusedRegistration(reason, uris) {
  console.warn('sday-oauth register refused ' + JSON.stringify({ reason, redirects: callbackNote(uris) }));
}
async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim()!=='application/json') return null;
  let value = req.body;
  if (value==null) {
    let text = '';
    for await (const part of req) {
      text += part;
      if (text.length>maxJsonChars) return null;
    }
    value = text;
  }
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value==='string') {
    if (value.length>maxJsonChars) return null;
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value==='object' && !Array.isArray(value) && JSON.stringify(value).length<=maxJsonChars ? value : null;
}

export function createOauthDatabase(cfg, fetcher=fetch) {
  return async (op, p) => {
    const response = await fetcher(new URL('/rest/v1/rpc/dday_mcp_oauth',cfg.db),{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{apikey:cfg.supabaseKey,'Content-Type':'application/json'},
      body:JSON.stringify({p_server:cfg.serverKey,p_op:op,p}),
    });
    if (!response.ok) throw new Error('OAuth DB unavailable');
    return await response.json()===true;
  };
}

// Runs inside the first-party approval page. The form proof never goes in a URL,
// cookie, storage, or cross-origin request.
function submitFromPage() {
  const form=document.querySelector('form[data-form-proof]');
  if(!form) return;
  const message=document.querySelector('[role="alert"]');
  const button=form.querySelector('button[type="submit"]');
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(button.disabled) return;
    button.disabled=true;
    message.hidden=false;
    message.textContent='확인 중이에요…';
    try {
      const response=await fetch(form.action,{method:'POST',mode:'same-origin',credentials:'omit',
        redirect:'error',referrerPolicy:'no-referrer',body:new URLSearchParams(new FormData(form)),
        headers:{'X-SDAY-Consent-Proof':form.dataset.formProof}});
      const data=await response.json();
      if(response.ok&&typeof data.callback==='string'){
        const dest=new URL(data.callback);
        // The server only issues the callback of the app that started this approval.
        if(dest.protocol!=='https:'||dest.origin!==form.dataset.callbackOrigin) throw new Error('Invalid callback');
        const link=document.createElement('a');
        link.href=dest.href; link.rel='noreferrer'; document.body.append(link); link.click();
        return;
      }
      if(response.ok&&data.revoked===true){form.remove();message.textContent='연결을 끊었어요.';return;}
      const errors={consent_expired:'승인 요청이 만료됐어요. 연결하려는 앱에서 연결을 다시 시작해 주세요.',
        invalid_consent_ticket:'승인 요청을 확인할 수 없어요. 연결하려는 앱에서 연결을 다시 시작해 주세요.',
        consent_proof_invalid:'같은 승인 화면을 새로 열어 주세요.',
        board_check_failed:'보드 코드 또는 승인 요청을 확인해 주세요.',
        invalid_request:'제출을 확인할 수 없어요. 연결하려는 앱에서 연결을 다시 시작해 주세요.'};
      message.textContent=Object.hasOwn(errors,data.error)?errors[data.error]:'잠시 연결할 수 없어요. 이 화면에서 다시 시도해 주세요.';
    } catch {
      message.textContent='잠시 연결할 수 없어요. 이 화면에서 다시 시도해 주세요.';
    } finally {
      button.disabled=false;
    }
  });
}

// Styles and the logo are inline: the approval pages load no outside resources.
// Every response gets its own style nonce, so the page can be styled under a strict CSP.
const logo = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#2C4BD1"/>' +
  '<g fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M50 24A7 7 0 0 0 43 17H21A7 7 0 0 0 14 24V31H50V43A7 7 0 0 1 43 50H21A7 7 0 0 1 14 43V38"/>' +
  '<path d="M23 11.5v8M41 11.5v8"/></g></svg>';
const pageCss = `
:root{color-scheme:light dark;--bg:#F2F4F8;--card:#fff;--ink:#1C2540;--sub:#5B6477;--rule:#E3E7EF;--blue:#2C4BD1;--soft:#EAEEFF;--red:#D92D20;--redsoft:#FEF0EE}
@media(prefers-color-scheme:dark){:root{--bg:#10131C;--card:#1A1F2C;--ink:#E6EAF3;--sub:#9AA3B8;--rule:#2A3142;--blue:#5B7BFF;--soft:#222B4A;--red:#FF6B5E;--redsoft:#3A1F1D}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif}
main{width:100%;max-width:400px}
.card{background:var(--card);border-radius:24px;padding:28px 24px;box-shadow:0 1px 2px rgba(20,30,60,.06),0 8px 28px rgba(20,30,60,.08)}
.brand{display:flex;align-items:center;gap:10px;margin:0 0 22px;font-weight:800;font-size:17px}
.brand svg{width:36px;height:36px;border-radius:10px}
h1{margin:0 0 8px;font-size:21px;line-height:1.35;letter-spacing:-.3px}
p{margin:0 0 14px;color:var(--sub)}
.perm{list-style:none;margin:0 0 14px;padding:4px 14px;background:var(--bg);border-radius:16px}
.perm li{position:relative;padding:10px 0 10px 28px;font-size:14px;border-top:1px solid var(--rule)}
.perm li:first-child{border-top:0}
.perm li::before{position:absolute;left:0;top:11px;width:18px;height:18px;border-radius:50%;font-size:11px;font-weight:800;line-height:18px;text-align:center}
.perm .yes::before{content:"\\2713";background:var(--soft);color:var(--blue)}
.perm .no::before{content:"\\2013";background:var(--rule);color:var(--sub)}
.note{font-size:13px}
.alert{margin:0 0 14px;padding:10px 12px;border-radius:12px;background:var(--redsoft);color:var(--red);font-size:14px}
.alert[hidden]{display:none}
form{margin:18px 0 0}
label{display:block;margin:0 0 6px;font-size:13px;font-weight:700;color:var(--sub)}
input[type=password]{width:100%;height:52px;padding:0 16px;border:1.5px solid var(--rule);border-radius:14px;background:var(--card);color:var(--ink);font:inherit;font-size:16px;letter-spacing:.5px}
input[type=password]:focus{outline:0;border-color:var(--blue);box-shadow:0 0 0 4px var(--soft)}
button{width:100%;height:52px;margin-top:12px;border:0;border-radius:14px;background:var(--blue);color:#fff;font:inherit;font-size:16px;font-weight:800;cursor:pointer}
button.danger{background:var(--red)}
button:disabled{opacity:.6;cursor:default}
label.opt{display:flex;gap:10px;align-items:flex-start;margin:0 0 16px;padding:12px;border-radius:14px;background:var(--bg);color:var(--ink);font-size:14px;font-weight:600;cursor:pointer}
label.opt input{flex:none;width:20px;height:20px;margin:1px 0 0;accent-color:var(--blue)}
label.opt small{display:block;margin-top:2px;color:var(--sub);font-size:13px;font-weight:400}
`;
const csp = (styleNonce, scriptNonce) => "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'nonce-"+styleNonce+"'"+
  (scriptNonce ? "; connect-src 'self'; script-src 'nonce-"+scriptNonce+"'" : '');

export function createOauthHandler(cfg, database=createOauthDatabase(cfg)) {
  const prefix='/api/mcp-oauth/';
  const reply=(res,status,type,body)=>res.writeHead(status,{'Content-Type':type}).end(body);
  const json=(res,status,body)=>reply(res,status,'application/json; charset=utf-8',JSON.stringify(body));
  const html=(res,status,body,scriptNonce)=>{
    const styleNonce=random();
    res.setHeader('Content-Security-Policy',csp(styleNonce,scriptNonce));
    return reply(res,status,'text/html; charset=utf-8',
      '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
      '<meta name="color-scheme" content="light dark"><title>S-DAY 일정 연결</title>'+
      '<style nonce="'+styleNonce+'">'+pageCss+'</style>'+
      '<main><section class="card"><div class="brand">'+logo+'<span>S-DAY</span></div>'+body+'</section></main></html>');
  };
  const screen=(res,status,op,ticket,notice='',formKey,entry=cfg.clients[0])=>{
    // Native form navigation must retain a same-origin Origin header. Do not
    // send the OAuth URL, query, or POST data as an HTTP referrer.
    res.setHeader('Referrer-Policy','strict-origin');
    const nonce=formKey?random():null;
    const approve=op==='approve';
    return html(res,status,
    '<h1>'+(approve?enc(entry.name)+'에 일정 읽기를 허용할까요?':'연결을 끊을까요?')+'</h1>'+
    (approve
      ?'<ul class="perm"><li class="yes">직접 추가한 일정과 스마트캠퍼스 일정의 제목 · 과목 · 날짜 · 시간을 읽어요</li>'+
        '<li class="no">일정을 수정하거나 삭제할 수 없어요</li>'+
        '<li class="no">링크 · 공부 기록은 볼 수 없어요</li></ul>'+
        '<p class="note">보드 코드는 '+enc(entry.name)+'에 전달되지 않아요.</p>'
      :'<p>끊으면 이미 발급된 읽기 토큰도 바로 사용할 수 없어요. 다시 연결하려면 앱에서 새로 승인하면 돼요.</p>')+
    '<p class="alert" role="alert"'+(notice?'':' hidden')+'>'+enc(notice)+'</p>'+
    '<form action="'+prefix+(approve?'authorize':'revoke')+'" method="post"'+
    (formKey?' data-form-proof="'+enc(formKey)+'" data-callback-origin="'+enc(entry.origin)+'"':'')+'>'+
    '<input type="hidden" name="ticket" value="'+enc(ticket)+'">'+
    (approve?'<label class="opt"><input type="checkbox" name="details" value="1"><span>장소와 메모도 읽기 허용 <small>선택 · 메모에는 개인적인 내용이 있을 수 있어요</small></span></label>':'')+
    '<label for="board-code">S-DAY 보드 코드</label>'+
    '<input id="board-code" name="board_code" type="password" required maxlength="80" autocomplete="off" spellcheck="false">'+
    '<button type="submit"'+(approve?'':' class="danger"')+'>'+(approve?'읽기 허용':'연결 해제')+'</button></form>'+
    (nonce?'<script nonce="'+nonce+'">('+submitFromPage.toString()+')();</script>':''),nonce);
  };
  // Each open form gets its own host-only cookie, so another popup or
  // reopened approval cannot overwrite its browser binding.
  const cookieName=rid=>'__Host-sday-mcp-consent-'+rid;
  const cookieOptions='; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=';
  const entryFor=binding=>cfg.clients.find(c=>c.binding===binding);
  const acceptTicket=(res,record,op,entry=cfg.clients[0])=>{
    const browserKey=random(), formKey=random();
    res.setHeader('Set-Cookie',cookieName(record.rid)+'='+browserKey+cookieOptions+ttl);
    screen(res,200,op,seal(cfg,{...record,binding:entry.binding,browserProof:digest(browserKey),formProof:digest(formKey),op}),'',formKey,entry);
  };
  return async (req,res,canonicalPath) => {
    try {
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.setHeader('X-Frame-Options','DENY');
      if (req.headers.host !== new URL(cfg.issuer).host) return json(res,400,{error:'invalid_request'});
      const u=new URL(req.url,cfg.issuer), p=u.searchParams;
      const path=canonicalPath??u.pathname;
      if (path==='/.well-known/oauth-authorization-server' && req.method==='GET') return json(res,200,oauthMetadata(cfg));
      if (path===prefix+'register') {
        // Dynamic client registration (RFC 7591). Every callback in the request must be exactly the
        // fixed address of one app (Claude, or ChatGPT's platform callback), so a registration can
        // never send an approval code anywhere else. Other metadata is not trusted: the answer always
        // states this server's own fixed settings. ChatGPT's per-connection callbacks are never
        // registrable: anyone could aim an approval at a callback of their own.
        if (req.method!=='POST') return json(res,405,{error:'invalid_request'});
        if (!cfg.clients.some(c=>c.open)) return json(res,404,{error:'invalid_request'});
        const meta=await jsonBody(req);
        if (!meta) { logRefusedRegistration('invalid_body'); return json(res,400,{error:'invalid_client_metadata',error_description:'invalid_body'}); }
        const uris=meta.redirect_uris;
        const entry=Array.isArray(uris)&&uris.length&&uris.length<=4?cfg.clients.find(c=>c.open&&uris.every(u=>u===c.redirect)):undefined;
        if (!entry) { logRefusedRegistration('callback_not_allowed', uris); return json(res,400,{error:'invalid_redirect_uri',error_description:'callback_not_allowed'}); }
        return json(res,201,{client_id:entry.client,client_id_issued_at:Math.floor(Date.now()/1000),
          redirect_uris:[entry.redirect],grant_types:['authorization_code','refresh_token'],response_types:['code'],
          token_endpoint_auth_method:'none',scope:readScope});
      }
      if (path===prefix+'authorize' && req.method==='GET') {
        const names=['response_type','response_mode','client_id','redirect_uri','resource','scope','code_challenge','code_challenge_method','state'];
        // RFC 6749 permits unrecognized extension parameters and an omitted scope.
        // Never infer client, redirect, resource or PKCE from those extensions.
        const state = p.get('state');
        let reason;
        const entry=noRepeats(p,names)?cfg.clients.find(c=>c.client===p.get('client_id')):undefined;
        if (!noRepeats(p,names)) reason='duplicate_parameter';
        else if (p.get('response_type')!=='code'||(p.has('response_mode')&&p.get('response_mode')!=='query')) reason='unsupported_response';
        else if (!entry) reason='client_mismatch';
        else if (p.get('redirect_uri')!==entry.redirect) reason='callback_mismatch';
        else if (p.get('resource')!==cfg.resource) reason='resource_mismatch';
        else if (p.get('scope')&&p.get('scope')!==readScope) reason='unsupported_scope';
        else if (p.get('code_challenge_method')!=='S256'||!pkce.test(p.get('code_challenge')??'')) reason='invalid_pkce';
        else if (!state||/[\x00-\x1f\x7f]/.test(state)||new URLSearchParams({state}).toString().length>maxStateBytes) reason='invalid_state';
        // Fixed labels only: never include the request URL, submitted values, or board code.
        if (reason) return json(res,400,{error:'invalid_request',error_description:reason});
        return acceptTicket(res,{rid:random(),state,challenge:p.get('code_challenge')},'approve',entry);
      }
      if(path===prefix+'revoke' && req.method==='GET') return acceptTicket(res,{rid:random()},'revoke');
      if (req.method!=='POST') return json(res,405,{error:'invalid_request'});
      const body=await form(req);
      if (!body) return json(res,400,{error:'invalid_request'});
      if (path===prefix+'authorize'||path===prefix+'revoke') {
        if(req.headers.origin!==cfg.issuer||!exact(body,['ticket','board_code','details'])) return json(res,403,{error:'invalid_request'});
        const op=path.endsWith('/authorize')?'approve':'revoke';
        const formKey=req.headers['x-sday-consent-proof'];
        const scripted=formKey!==undefined;
        const reject=(error,message)=>scripted?json(res,403,{error}):html(res,403,message);
        const ticket=unseal(cfg,body.get('ticket'));
        if (!ticket || ticket.op!==op)
          return reject('invalid_consent_ticket','<h1>승인 요청을 확인할 수 없어요</h1><p>연결하려는 앱에서 연결을 다시 시작해 주세요. (invalid_consent_ticket)</p>');
        if (ticket.deadline<=Math.floor(Date.now()/1000))
          return reject('consent_expired','<h1>승인 요청이 만료됐어요</h1><p>연결을 다시 시작해 주세요. (consent_expired)</p>');
        const cookie=cookieName(ticket.rid);
        const incoming=String(req.headers.cookie??'').split(/;\s*/).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1);
        const matches=(value,proof)=>typeof value==='string'&&hex.test(value)&&
          timingSafeEqual(Buffer.from(digest(value),'hex'),Buffer.from(proof,'hex'));
        if (scripted) {
          const fetchSite=req.headers['sec-fetch-site'];
          if ((fetchSite&&fetchSite!=='same-origin')||!matches(formKey,ticket.formProof))
            return json(res,403,{error:'consent_proof_invalid'});
        } else if (!matches(incoming,ticket.browserProof)) {
          return html(res,403,'<h1>이 브라우저의 승인 세션을 확인할 수 없어요</h1><p>같은 브라우저에서 연결을 시작하고 S-DAY 쿠키를 허용해 주세요. (consent_cookie_missing)</p>');
        }
        const board=body.get('board_code')??'';
        const boardFailure=message=>scripted?json(res,403,{error:'board_check_failed'}):screen(res,403,op,body.get('ticket'),message,undefined,entryFor(ticket.binding));
        if (!/^[A-Za-z0-9 -]{20,40}$/.test(board)) return boardFailure('보드 코드를 확인해 주세요.');
        if (op==='revoke') {
          if(!await database('revoke',{board_code:board})) return boardFailure('이 보드의 코드를 확인해 주세요.');
          res.setHeader('Set-Cookie',cookie+'='+cookieOptions+0);
          return scripted?json(res,200,{revoked:true}):html(res,200,'<h1>연결을 끊었어요</h1><p>기존 토큰으로 더 이상 일정을 읽을 수 없어요.</p>');
        }
        const code=random();
        if(!await database('approve',{board_code:board,rid:ticket.rid,code:digest(code),binding:ticket.binding,challenge:ticket.challenge,
          details:body.get('details')==='1'}))
          return boardFailure('보드 코드 또는 승인 요청을 확인해 주세요.');
        res.setHeader('Set-Cookie',cookie+'='+cookieOptions+0);
        const callback=new URL(entryFor(ticket.binding).redirect);
        callback.searchParams.set('code',code); callback.searchParams.set('state',ticket.state);
        callback.searchParams.set('iss',cfg.issuer);
        return scripted?json(res,200,{callback:callback.href}):res.writeHead(303,{Location:callback.href}).end();
      }
      if (path!==prefix+'token') return json(res,404,{error:'invalid_request'});
      const entry=cfg.clients.find(c=>c.client===body.get('client_id'));
      if (req.headers.authorization||body.has('client_secret')||body.has('client_assertion')||
          body.has('client_assertion_type')||!entry)
        return json(res,400,{error:'invalid_client'});
      const fields=['grant_type','client_id','code','code_verifier','redirect_uri','resource','refresh_token','scope'];
      if(!noRepeats(body,fields)) return json(res,400,{error:'invalid_request'});
      const grant=body.get('grant_type'), exchange=grant==='authorization_code';
      if(!exchange&&grant!=='refresh_token') return json(res,400,{error:'unsupported_grant_type'});
      if(body.get('resource')!==cfg.resource) return json(res,400,{error:'invalid_target'});
      if(body.get('scope')&&body.get('scope')!==readScope) return json(res,400,{error:'invalid_scope'});
      if(exchange?body.has('refresh_token'):['code','code_verifier','redirect_uri'].some(k=>body.has(k)))
        return json(res,400,{error:'invalid_request'});
      const proof=body.get(exchange?'code':'refresh_token')??'';
      const v=body.get('code_verifier')??'';
      if(!hex.test(proof)||(exchange&&(!verifier.test(v)||body.get('redirect_uri')!==entry.redirect)))
        return json(res,400,{error:'invalid_grant'});
      const access=random(), refresh=random();
      const ok=await database(exchange?'exchange':'refresh',{
        proof:digest(proof),binding:entry.binding,access:digest(access),refresh:digest(refresh),
        ...(exchange?{challenge:createHash('sha256').update(v).digest('base64url')}:{}),
      });
      if(!ok) return json(res,400,{error:'invalid_grant'});
      return json(res,200,{access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:ACCESS_SECONDS,scope:readScope});
    } catch {
      if(!res.headersSent) return json(res,503,{error:'temporarily_unavailable'});
      if(!res.writableEnded) res.end();
    }
  };
}
