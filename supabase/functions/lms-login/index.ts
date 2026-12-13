// lms-login: 학번 · 비밀번호로 스마트캠퍼스에 한 번 로그인해서 S-DAY용 액세스 토큰을 만들고 보드에 연결한다.
//
// - 비밀번호는 이 요청 동안 메모리에만 있고, 저장 · 로그 출력하지 않는다.
// - 로그인 세션(쿠키)도 토큰을 만든 뒤 버린다. 남는 것은 Canvas 액세스 토큰뿐 (Vault에 암호화 저장).
// - 학생은 스마트캠퍼스 설정 > 승인된 통합에서 "S-DAY" 토큰을 보고 언제든 삭제할 수 있다.
//
// 흐름 (숭실대 통합 로그인 → 스마트캠퍼스)
//  1) smartid.ssu.ac.kr 로그인 → sToken 쿠키
//  2) xn-sso/gw-cb.php?sToken=… → learningx/login/from_cc (Canvas 로그인용 일회용 비밀번호가 RSA로 암호화돼 내려옴)
//  3) 일회용 비밀번호를 풀어 /login/canvas 로 로그인 → Canvas 세션
//  4) POST /api/v1/users/self/tokens (세션 + CSRF) → 액세스 토큰
//  5) dday_set_canvas_token 으로 보드에 연결
//
// POST { code, id, pw } → { ok: true, lms } | { error: '<단계>' }

import { createClient } from "npm:@supabase/supabase-js@2";
import forge from "npm:node-forge@1.3.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const CANVAS = "https://canvas.ssu.ac.kr";
const SSO = "https://smartid.ssu.ac.kr";
const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36";

class StepError extends Error {}

/* ───── 쿠키를 도메인별로 들고 다니는 아주 작은 브라우저 ───── */
type Cookie = { name: string; value: string; domain: string };
class Browser {
  jar: Cookie[] = [];
  cookieFor(host: string) {
    return this.jar.filter((c) => host === c.domain || host.endsWith("." + c.domain)).map((c) => `${c.name}=${c.value}`).join("; ");
  }
  get(name: string, host: string) {
    return this.jar.find((c) => c.name === name && (host === c.domain || host.endsWith("." + c.domain)))?.value;
  }
  store(res: Response, host: string) {
    for (const sc of res.headers.getSetCookie()) {
      const [kv, ...attrs] = sc.split(";");
      const eq = kv.indexOf("=");
      if (eq <= 0) continue;
      const name = kv.slice(0, eq).trim(), value = kv.slice(eq + 1).trim();
      const dom = attrs.map((a) => a.trim()).find((a) => /^domain=/i.test(a))?.slice(7).replace(/^\./, "").toLowerCase() || host;
      this.jar = this.jar.filter((c) => !(c.name === name && c.domain === dom));
      if (value && !/expires=thu, 01 jan 1970/i.test(sc)) this.jar.push({ name, value, domain: dom });
    }
  }
  // 리다이렉트를 직접 따라가며 쿠키를 모은다
  async fetch(url: string, init: { method?: string; body?: BodyInit; headers?: Record<string, string> } = {}, hops = 10) {
    let cur = url, method = init.method ?? "GET", body = init.body;
    for (let i = 0; i <= hops; i++) {
      const host = new URL(cur).host;
      const res = await fetch(cur, {
        method, body, redirect: "manual", signal: AbortSignal.timeout(15000),
        headers: { "User-Agent": UA, Accept: "text/html,application/json;q=0.9,*/*;q=0.8", Cookie: this.cookieFor(host), ...(init.headers ?? {}) },
      });
      this.store(res, host);
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        cur = new URL(loc, cur).href; method = "GET"; body = undefined;
        continue;
      }
      return { res, url: cur, text: await res.text() };
    }
    throw new StepError("too_many_redirects");
  }
}

const decodeHtml = (v: string) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

// from_cc 페이지에서 RSA 개인키와 암호문을 찾아 일회용 비밀번호를 푼다
function decryptCanvasPassword(html: string) {
  const unesc = html.replace(/\\n/g, "\n").replace(/\\\//g, "/");
  const pem = unesc.match(/-----BEGIN RSA PRIVATE KEY-----[\s\S]+?-----END RSA PRIVATE KEY-----/)?.[0];
  if (!pem) return null;
  const body = pem.replace(/-----(BEGIN|END) RSA PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const key = forge.pki.privateKeyFromPem(`-----BEGIN RSA PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END RSA PRIVATE KEY-----`);
  // 따옴표 안의 긴 base64 문자열 중 키가 아닌 것 = 암호문
  const cands = [...unesc.matchAll(/["']([A-Za-z0-9+/=]{100,})["']/g)].map((m) => m[1]).filter((s) => !body.includes(s));
  for (const c of cands) {
    try {
      const pw = key.decrypt(forge.util.decode64(c), "RSAES-PKCS1-V1_5");
      if (pw) return pw;
    } catch { /* 다음 후보 */ }
  }
  return null;
}

async function createToken(id: string, pw: string) {
  const b = new Browser();

  // 1) 통합 로그인
  const ssoReferer = `${SSO}/Symtra_sso/smln.asp?apiReturnUrl=${encodeURIComponent(`${CANVAS}/xn-sso/gw-cb.php`)}`;
  await b.fetch(ssoReferer);
  const login = await b.fetch(`${SSO}/Symtra_sso/smln_pcs.asp`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: ssoReferer, Origin: SSO },
    body: new URLSearchParams({ in_tp_bit: "0", rqst_caus_cd: "03", userid: id, pwd: pw }),
  });
  const sToken = b.get("sToken", "smartid.ssu.ac.kr");
  if (!sToken) {
    // 학교가 경고창(alert)으로 사유를 보여 주는 경우
    const alertMsg = login.text.match(/alert\(\s*["']([^"']{2,120})["']/)?.[1];
    console.log("sso failed", login.res.status, alertMsg ? "alert" : "no-token");
    throw new StepError("wrong_credentials");
  }

  // 2) 스마트캠퍼스로 넘어가기 (lms.ssu.ac.kr 쪽이 동작, canvas 쪽은 예비)
  let cc: { res: Response; url: string; text: string } | null = null;
  for (const host of ["https://lms.ssu.ac.kr", CANVAS]) {
    try {
      const r = await b.fetch(`${host}/xn-sso/gw-cb.php?sToken=${encodeURIComponent(sToken)}&sIdno=${encodeURIComponent(id)}`, { headers: { Referer: ssoReferer } });
      if (r.url.includes("/learningx/login/from_cc")) { cc = r; break; }
      const q = new URL(r.url).search;
      if (q) {
        const r2 = await b.fetch(`${CANVAS}/learningx/login/from_cc${q}`, { headers: { Referer: r.url } });
        if (decryptCanvasPassword(r2.text) || r2.text.includes("pseudonym_session")) { cc = r2; break; }
      }
      console.log("gw-cb", host, r.res.status, new URL(r.url).pathname);
    } catch (e) { console.log("gw-cb error", host, e instanceof Error ? e.message : e); }
  }
  if (!cc) throw new StepError("sso_handoff_failed");

  // 3) Canvas 로그인
  const canvasPw = decryptCanvasPassword(cc.text);
  if (!canvasPw) { console.log("from_cc parse failed", cc.res.status, cc.text.length); throw new StepError("canvas_password_failed"); }
  const auth = cc.text.match(/name=["']authenticity_token["'][^>]*value=["']([^"']+)/)?.[1]
    ?? decodeURIComponent(b.get("_csrf_token", "canvas.ssu.ac.kr") ?? "");
  const form = new URLSearchParams({
    utf8: "✓", redirect_to_ssl: "1",
    "pseudonym_session[unique_id]": id, "pseudonym_session[password]": canvasPw, "pseudonym_session[remember_me]": "0",
  });
  if (auth) form.set("authenticity_token", decodeHtml(auth));
  await b.fetch(`${CANVAS}/login/canvas`, {
    method: "POST", body: form,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: cc.url, Origin: CANVAS },
  });
  const me = await b.fetch(`${CANVAS}/api/v1/users/self`, { headers: { Accept: "application/json" } });
  if (me.res.status !== 200) { console.log("canvas session check", me.res.status); throw new StepError("canvas_login_failed"); }

  // 4) 액세스 토큰 만들기 (학교 Canvas 버전에 따라 주소가 달라서 차례로 시도)
  let userId = "self";
  try { userId = String(JSON.parse(me.text.replace(/^while\(1\);/, "")).id ?? "self"); } catch { /* self */ }
  const csrf = decodeURIComponent(b.get("_csrf_token", "canvas.ssu.ac.kr") ?? "");
  const tries: [string, URLSearchParams][] = [
    [`/api/v1/users/self/tokens`, new URLSearchParams({ "token[purpose]": "S-DAY" })],
    [`/api/v1/users/${userId}/tokens`, new URLSearchParams({ "token[purpose]": "S-DAY" })],
    [`/profile/tokens`, new URLSearchParams({ "access_token[purpose]": "S-DAY", "purpose": "S-DAY" })],
  ];
  let token: string | undefined;
  for (const [path, form] of tries) {
    const made = await b.fetch(`${CANVAS}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "X-CSRF-Token": csrf, "X-Requested-With": "XMLHttpRequest", Referer: `${CANVAS}/profile/settings`, Origin: CANVAS },
      body: form,
    });
    try {
      const d = JSON.parse(made.text.replace(/^while\(1\);/, ""));
      const t = d?.token ?? d?.access_token?.token;   // 만든 직후 응답에만 전체 값이 들어 있음
      if (typeof t === "string" && t.length > 20) { token = t; break; }
      console.log("token create", path, made.res.status, Object.keys(d ?? {}).join(","));
    } catch { console.log("token create", path, made.res.status, "not-json"); }
  }
  if (!token) throw new StepError("token_create_failed");

  // 세션은 여기서 끝: 로그아웃해서 서버 쪽 세션도 정리
  try { await b.fetch(`${CANVAS}/logout`, { method: "DELETE", headers: { "X-CSRF-Token": csrf } }); } catch { /* 무시 */ }
  return token;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const body = await req.json().catch(() => ({}));
  const code = typeof body?.code === "string" ? body.code : "";
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  const pw = typeof body?.pw === "string" ? body.pw : "";
  if (!code) return json({ error: "missing_code" }, 400);
  if (!/^\d{6,10}$/.test(id) || !pw || pw.length > 100) return json({ error: "wrong_credentials" }, 400);

  const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  // 보드 코드가 맞는지 먼저 확인 (학교에 로그인하기 전에)
  const { error: codeErr } = await supa.rpc("dday_canvas_status", { p_code: code });
  if (codeErr) return json({ error: "invalid_code" }, 404);

  let token: string;
  try {
    token = await createToken(id, pw);
  } catch (e) {
    const step = e instanceof StepError ? e.message : "login_failed";
    if (!(e instanceof StepError)) console.error("lms-login", e instanceof Error ? e.message : e);
    return json({ error: step }, 502);
  }

  const { data, error } = await supa.rpc("dday_set_canvas_token", { p_code: code, p_token: token });
  if (error) return json({ error: "save_failed" }, 500);
  return json({ ok: true, lms: data });
});
