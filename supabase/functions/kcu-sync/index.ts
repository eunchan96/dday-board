// kcu-sync: 숭실사이버대(lms.kcu.ac) 강의 영상 · 퀴즈 · 과제 · 시험 마감을 보드로 가져온다.
//
// - 사이버대 LMS는 Canvas가 아니라 토큰이 없어서, 매번 포털(portal.kcu.ac)에 로그인한다.
//   아이디 · 비밀번호는 사용자 동의 아래 Vault에 암호화 보관하고(dday_svc_kcu_set), 여기서만 꺼내 쓴다. 로그에는 남기지 않는다.
// - 로그인 · 화면 해석 방식은 chlwhdtn03/lms-api (Apache-2.0)의 CyberAuthService · CyberCourseService를 참고했다.
//
// 호출
//  - 연결:      POST { code, id, pw }          → 로그인 확인 후 저장하고 바로 가져오기
//  - 가져오기:  POST { code }                  → 그 보드만
//  - 예약 실행: POST + 헤더 x-cron-secret       → 연동된 모든 보드

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import forge from "npm:node-forge@1.3.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const PORTAL = "https://portal.kcu.ac";
const LMS = "https://lms.kcu.ac";
const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36";
const DAY = 864e5;

class StepError extends Error {}

/* ───── 쿠키를 들고 다니는 작은 브라우저 ───── */
type Cookie = { name: string; value: string; domain: string };
class Browser {
  jar: Cookie[] = [];
  cookieFor(host: string) {
    return this.jar.filter((c) => host === c.domain || host.endsWith("." + c.domain)).map((c) => `${c.name}=${c.value}`).join("; ");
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
  async fetch(url: string, init: { method?: string; form?: Record<string, string>; follow?: boolean } = {}) {
    let cur = url, method = init.method ?? (init.form ? "POST" : "GET");
    let body: URLSearchParams | undefined = init.form ? new URLSearchParams(init.form) : undefined;
    for (let i = 0; i <= 8; i++) {
      const host = new URL(cur).host;
      const res = await fetch(cur, {
        method, body, redirect: "manual", signal: AbortSignal.timeout(20000),
        headers: {
          "User-Agent": UA, Accept: "text/html,application/json;q=0.9,*/*;q=0.8", Cookie: this.cookieFor(host),
          ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
      });
      this.store(res, host);
      const loc = res.headers.get("location");
      if (init.follow !== false && res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        cur = new URL(loc, cur).href; method = "GET"; body = undefined;
        continue;
      }
      return { status: res.status, url: cur, text: await res.text() };
    }
    throw new StepError("too_many_redirects");
  }
}

const strip = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
const attr = (html: string, name: string) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1];

/* ───── 로그인 ───── */
function rsaHex(modHex: string, expHex: string, text: string) {
  const key = forge.pki.setRsaPublicKey(new forge.jsbn.BigInteger(modHex, 16), new forge.jsbn.BigInteger(expHex, 16));
  return forge.util.bytesToHex(key.encrypt(forge.util.encodeUtf8(text), "RSAES-PKCS1-V1_5"));
}

async function login(b: Browser, id: string, pw: string) {
  const pk = await b.fetch(`${PORTAL}/publickeys?_=${Date.now()}`);
  let key: { modulus?: string; publicExponent?: string };
  try { key = JSON.parse(pk.text); } catch { throw new StepError("kcu_unavailable"); }
  if (!key.modulus || !key.publicExponent) throw new StepError("kcu_unavailable");
  await b.fetch(`${PORTAL}/sso/login`, {
    form: { uid: rsaHex(key.modulus, key.publicExponent, id), upw: rsaHex(key.modulus, key.publicExponent, pw), returnUrl: "", firebaseToken: "noToken", firebaseType: "noType" },
  });
  // LMS 세션이 바로 자리잡지 않아 한 번 따라가고, 두 번째 응답에서 로그인 여부(loginUserNo)를 확인
  await b.fetch(`${LMS}/atnlcSubj/list`, { form: { menuGrpCd: "new_SSJU" } });
  const v = await b.fetch(`${LMS}/atnlcSubj/list`, { form: { menuGrpCd: "new_SSJU" }, follow: false });
  const userNo = v.text.match(/id="loginUserNo"\s+value="([^"]*)"/i)?.[1];
  if (!userNo) throw new StepError("kcu_wrong_credentials");
  return v.text;   // 수강과목 목록 화면
}

/* ───── 화면 해석 ───── */
type Subject = { name: string; year: string; smst: string; cose: string; dert: string };
function parseSubjects(html: string): Subject[] {
  const out: Subject[] = [];
  for (const m of html.matchAll(/<div class="inBoxCont" data-shyr="([^"]*)" data-smst-cd="([^"]*)"[^>]*>([\s\S]*?)<!--\/\/\s*inBoxCont\s*-->/gi)) {
    const block = m[3];
    const name = strip(block.match(/<div class="inBoxTit">\s*<strong>([\s\S]*?)<\/strong>/i)?.[1] ?? "");
    const cose = attr(block, "data-cose-cd") ?? "";
    if (name && cose) out.push({ name, year: m[1], smst: m[2], cose, dert: attr(block, "data-dert-cd") ?? "" });
  }
  return out;
}

// 출석인정기간 끝 → 마감 (시각이 없으면 그날 23:59:59, 한국 시간)
function periodEnd(period: string) {
  const end = (period.split("~")[1] ?? period).trim();
  const d = end.match(/(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})/);
  if (!d) return null;
  const t = end.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const p2 = (v: string) => v.padStart(2, "0");
  return `${d[1]}-${p2(d[2])}-${p2(d[3])}T${t ? `${p2(t[1])}:${t[2]}:${t[3] ?? "00"}` : "23:59:59"}+09:00`;
}

type Lecture = { week: number; topic: string; due: string | null; no: number; done: boolean };
function parseLectures(html: string): Lecture[] {
  const out: Lecture[] = [];
  let week = 0, topic = "", due: string | null = null;
  for (const m of html.matchAll(/<tr\s+class="(weekAll|week|mAccordion)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cls = m[1], row = m[0];
    if (cls === "mAccordion") continue;
    if (cls === "weekAll") {
      week = Number(row.match(/<td rowspan="3">(\d+)주<\/td>/i)?.[1] ?? 0);
      due = periodEnd(strip(row.match(/<td rowspan="3">\d+주<\/td>\s*<td rowspan="3">([\s\S]*?)<\/td>/i)?.[1] ?? ""));
      topic = strip(row.match(/class="tit">([\s\S]*?)<\/span>/i)?.[1] ?? "");
    }
    const no = Number(attr(row, "data-lect-no"));
    if (!week || !Number.isFinite(no) || !no) continue;
    const pct = Number(row.match(/class="inPercent">[\s\S]*?<strong>(\d+)<\/strong>/i)?.[1] ?? 0);
    out.push({ week, topic, due, no, done: pct >= 100 });
  }
  return out;
}

type Evaluation = { type: string; typeName: string; round: string; week: string; title: string; end: string; status: string; resub: boolean };
function parseEvaluations(html: string): Evaluation[] {
  const tbody = html.match(/<table id="tblEvl">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i)?.[1];
  if (!tbody) return [];
  const out: Evaluation[] = [];
  for (const m of tbody.matchAll(/<tr\s+(data-evl-type="[^"]*"[^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => {
      const t = strip(c[1].replace(/<span class="mTxt">[\s\S]*?<\/span>/gi, ""));
      return t === "-" ? "" : t;
    });
    out.push({
      type: attr(m[1], "data-evl-type") ?? "", typeName: cells[0] ?? "", round: cells[1] ?? "", week: cells[2] ?? "",
      title: cells[3] ?? "", end: (cells[5] ?? "").match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)?.[0] ?? "",
      status: (cells[8] ?? "").replace(/\s/g, ""), resub: attr(m[1], "data-is-add") === "1",
    });
  }
  return out;
}
const DONE = new Set(["제출", "제출완료", "응시", "응시완료", "완료", "참여", "참여완료", "평가완료", "채점완료"]);

// 짧고 안정적인 id 조각 (같은 항목은 항상 같은 값)
async function hashId(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s)));
  return [...d.slice(0, 6)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/* ───── 가져오기 ───── */
type Item = { id: string; kind?: string; title: string; subject: string; due: string; link: string; submitted: boolean; missing: boolean };

async function collect(id: string, pw: string): Promise<Item[]> {
  const b = new Browser();
  const subjects = parseSubjects(await login(b, id, pw));
  const now = Date.now();
  const near = (iso: string) => Math.abs(Date.parse(iso) - now) <= 120 * DAY;
  const items: Item[] = [];
  // 과목마다 강의실을 바꿔 가며 읽어야 해서(서버가 마지막 강의실을 기억함) 차례로
  for (const s of subjects) {
    const course = `${s.year}${s.smst}${s.cose}`;
    const enter = { menuCd: "05082", currSub: "05082", prgmId: "LRN_LM_S_018", subjType: "atnlcSubj", authrtSeCd: "", shyr: s.year, smstCd: s.smst, coseCd: s.cose, dertCd: s.dert };
    const link = `${LMS}/atnlcSubj/list`;
    try {
      const page = await b.fetch(`${LMS}/atnlcSubj/atnlcApe/list`, { form: enter });
      for (const l of parseLectures(page.text)) {
        if (!l.due || !near(l.due)) continue;
        items.push({
          id: `canvas-kcu-${course}-w${l.week}-${l.no}`, kind: "todo",
          title: `${l.week}주차 ${l.no}강${l.topic ? ` ${l.topic}` : ""}`.slice(0, 200),
          subject: s.name.slice(0, 40), due: l.due, link, submitted: l.done, missing: false,
        });
      }
      const ev = await b.fetch(`${LMS}/atnlcSubj/lrnEvlApyexm/list`, { form: { currSub: "05059", prgmId: "05059", subjType: "atnlcSubj", authrtSeCd: "" } });
      const room = ev.text.match(/<input\b[^>]*\bid="coseCd"[^>]*\bvalue="([^"]*)"/i)?.[1];
      if (room !== undefined && room !== s.cose) { console.log("kcu classroom mismatch"); continue; }   // 다른 강의실 응답이면 버림
      // 본제출 · 재제출 행은 같은 항목: 하나로 합침
      const groups = new Map<string, Evaluation[]>();
      for (const e of parseEvaluations(ev.text)) {
        if (!["02", "03", "04", "06"].includes(e.type) || !e.title || !e.end) continue;   // 퀴즈 · 과제 · 토론 · 시험 (출석 등은 뺌)
        const k = `${e.type}:${e.round}:${e.week}:${e.title}`;
        groups.set(k, [...(groups.get(k) ?? []), e]);
      }
      for (const [k, rows] of groups) {
        const e = rows.find((r) => !r.resub) ?? rows[0];
        const due = `${e.end.replace(" ", "T")}:00+09:00`;
        if (!near(due)) continue;
        const done = rows.some((r) => DONE.has(r.status));
        items.push({
          id: `canvas-kcu-${course}-e${await hashId(k)}`, kind: e.type === "06" ? "exam" : undefined,
          title: e.title.slice(0, 200), subject: s.name.slice(0, 40), due, link, submitted: done,
          missing: !done && Date.parse(due) < now,
        });
      }
    } catch (err) {
      if (err instanceof StepError) throw err;
      console.log("kcu subject failed", err instanceof Error ? err.message : err);
    }
  }
  console.log("kcu collected", subjects.length, "subjects", items.length, "items");
  return items;
}

async function syncBoard(supa: SupabaseClient, board: string, login: { id?: string; pw?: string } | null) {
  if (!login?.id || !login?.pw) return { error: "kcu_not_connected" };
  try {
    const items = await collect(login.id, login.pw);
    const { data, error } = await supa.rpc("dday_svc_kcu_merge", { p_board: board, p_items: items });
    if (error) return { error: "merge_failed" };
    return { ...data, total: items.length };
  } catch (e) {
    const code = e instanceof StepError ? e.message : "kcu_fetch_failed";
    if (!(e instanceof StepError)) console.error("kcu sync", e instanceof Error ? e.message : e);
    await supa.rpc("dday_svc_kcu_merge", { p_board: board, p_items: [], p_error: code });
    return { error: code };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // 예약 실행
  const secret = req.headers.get("x-cron-secret");
  if (secret) {
    const { data: ok } = await supa.rpc("dday_svc_cron_ok", { p_secret: secret });
    if (ok !== true) return json({ error: "unauthorized" }, 401);
    const { data } = await supa.rpc("dday_svc_kcu_targets");
    const results = [];
    for (const t of (data ?? []) as { board_id: string; login: { id: string; pw: string } | null }[]) results.push(await syncBoard(supa, t.board_id, t.login));
    return json({ boards: results.length, results });
  }

  const body = await req.json().catch(() => ({}));
  const code = typeof body?.code === "string" ? body.code : "";
  if (!code) return json({ error: "missing_code" }, 400);
  const { data: st, error: stErr } = await supa.rpc("dday_canvas_status", { p_code: code });
  if (stErr || !st) return json({ error: "invalid_code" }, 404);

  // 연결: 로그인되는지 먼저 확인하고 저장
  if (typeof body?.id === "string" && typeof body?.pw === "string") {
    const id = body.id.trim(), pw = body.pw;
    if (!id || !pw || id.length > 40 || pw.length > 100) return json({ error: "kcu_wrong_credentials" }, 400);
    let items: Item[];
    try { items = await collect(id, pw); }
    catch (e) {
      const code2 = e instanceof StepError ? e.message : "kcu_fetch_failed";
      if (!(e instanceof StepError)) console.error("kcu connect", e instanceof Error ? e.message : e);
      return json({ error: code2 }, 502);
    }
    const { data: bid, error: bErr } = await supa.rpc("dday_svc_board_id", { p_code: code });
    if (bErr || !bid) return json({ error: "invalid_code" }, 404);
    const { error: setErr } = await supa.rpc("dday_svc_kcu_set", { p_board: bid, p_id: id, p_pw: pw });
    if (setErr) return json({ error: "save_failed" }, 500);
    const { data: merged } = await supa.rpc("dday_svc_kcu_merge", { p_board: bid, p_items: items });
    const { data: lms } = await supa.rpc("dday_canvas_status", { p_code: code });
    return json({ ok: true, lms, ...(merged ?? {}), total: items.length });
  }

  // 가져오기 (그 보드만)
  const { data: rows } = await supa.rpc("dday_svc_kcu_targets", { p_code: code });
  const t = (rows ?? [])[0] as { board_id: string; login: { id: string; pw: string } | null } | undefined;
  if (!t) return json({ error: "kcu_not_connected" }, 400);
  const r = await syncBoard(supa, t.board_id, t.login);
  return json(r, "error" in r ? 502 : 200);
});
