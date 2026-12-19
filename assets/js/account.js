// 구글 · 카카오 계정 연결(복구용). 로그인은 Supabase Auth가 하고, 여기서는 PKCE로 한 번 로그인해서
// 연결 · 복구 호출에만 쓰고 바로 버린다(토큰을 저장하지 않는다). 보드 코드가 기본 열쇠이고 계정은 되찾는 용도다.
import { AUTH_BASE, ANON_KEY } from './api.js';

export const PROVIDERS = { google: '구글', kakao: '카카오' };
const KEY = 'sday.auth';      // 로그인 화면에 갔다 오는 동안만 sessionStorage에 두는 PKCE 검증값
const MAX_AGE = 10 * 60 * 1000;

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); };

export async function startLogin(provider, purpose) {
  if (!PROVIDERS[provider]) throw new Error('unknown_provider');
  const verifier = random(48);                                           // 64자
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem(KEY, JSON.stringify({ verifier, purpose, at: Date.now() }));
  const url = new URL(`${AUTH_BASE}/auth/v1/authorize`);
  url.search = new URLSearchParams({ provider, redirect_to: location.origin, code_challenge: challenge, code_challenge_method: 's256' });
  location.assign(url.href);
}

// 로그인에서 돌아온 주소(?code=…)면 로그인을 마치고 { purpose, token, email }, 실패면 { error }, 해당 없으면 null
export async function finishLogin() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code'), error = params.get('error_description') || params.get('error');
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { /* 없음 */ }
  if (!saved || (!code && !error)) return null;
  try { sessionStorage.removeItem(KEY); } catch { /* 무시 */ }
  history.replaceState(null, '', location.pathname + location.hash);      // 주소창에서 ?code 지우기
  if (error || !code) return { error: error || 'cancelled' };
  if (Date.now() - saved.at > MAX_AGE) return { error: 'expired' };
  const res = await fetch(`${AUTH_BASE}/auth/v1/token?grant_type=pkce`, {
    method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ auth_code: code, code_verifier: saved.verifier }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.access_token) return { error: 'exchange_failed' };
  return { purpose: saved.purpose, token: data.access_token, email: data.user?.email || '' };
}

// 로그인한 계정으로 RPC 호출 (복구용 함수는 anon에게는 막혀 있다)
export async function callAs(token, fn, body) {
  let res;
  try {
    res = await fetch(`${AUTH_BASE}/rest/v1/rpc/${fn}`, {
      method: 'POST', headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
  } catch { throw new Error('network'); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new Error(data?.message || `http_${res.status}`);
  return data;
}
