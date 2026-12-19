// 노션 임베드: /embed?key=<열쇠>[&view=list|calendar|record|timer][&theme=light|dark]
//  list(기본) · calendar · record(오늘 공부 타임라인): 폰 위젯과 같은 읽기 전용 위젯 열쇠. 새로 만들면 막힌다
//  timer: 타이머를 켜고 끄는 별도의 타이머 열쇠 (설정 → 위젯에서 따로 만듦)
import { WIDGET_URL, rpc } from './api.js';

const q = new URLSearchParams(location.search);
const KEY = (q.get('key') || q.get('k') || '').trim();
const VIEW = ['calendar', 'record', 'timer'].includes(q.get('view')) ? q.get('view') : 'list';
if (q.get('theme') === 'light' || q.get('theme') === 'dark') document.documentElement.dataset.theme = q.get('theme');

const root = document.getElementById('root');
const W = ['일', '월', '화', '수', '목', '금', '토'];
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// 종류 기본색 (시험 빨강 · 과제 노랑 · 할 일 파랑), 기타 종류는 서버가 준 색
const KIND = { exam: '#F08A8D', assignment: '#F2C55C', todo: '#7FA2EE' };
const colorOf = it => (it.c && /^#[0-9A-Fa-f]{6}$/.test(it.c) ? it.c : KIND[it.kind] || KIND.assignment);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const note = text => { root.replaceChildren(el('p', 'msg', text)); };

function ddayText(t, now) {
  const due = new Date(t.due), ms = due - now;
  // 마감이 아닌 기타 일정: 남은 시간 대신 종일 / 시작 시각 (끝나는 시각이 있으면 끝날 때까지 "진행 중")
  if (t.event) {
    if (ms < 0) return t.endAt && now < new Date(t.endAt) ? '진행 중' : '지남';
    return t.allDay ? '종일' : `${pad(due.getHours())}:${pad(due.getMinutes())}`;
  }
  if (t.kind === 'exam' && ms < 0) return '시험 중';
  if (ms < 0) return '지남';
  if (ms < 864e5) { const h = Math.floor(ms / 36e5); return h ? `${h}시간` : `${Math.max(1, Math.floor(ms / 6e4))}분`; }
  const days = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  return days === 0 ? 'D-DAY' : `D-${days}`;
}

function renderList(d) {
  const now = new Date();
  const todayKey = dayKey(now);
  const rows = (d.upcoming || []).filter(t => (t.d || dayKey(new Date(t.due))) >= todayKey);
  const days = [];
  for (const t of rows) {
    const k = t.d || dayKey(new Date(t.due));
    const last = days[days.length - 1];
    if (last && last.k === k) last.list.push(t); else days.push({ k, list: [t] });
  }
  // 첫 줄은 늘 오늘
  if (!days.length || days[0].k !== todayKey) days.unshift({ k: todayKey, list: [] });
  const frag = document.createDocumentFragment();
  for (const { k, list } of days) {
    const dt = new Date(`${k}T00:00:00`);
    const day = el('section', 'day');
    const dh = el('div', 'dh' + (k === todayKey ? ' today' : dt.getDay() === 0 ? ' sun' : ''));
    dh.append(el('span', null, W[dt.getDay()]), el('small', null, String(dt.getDate())));
    const ul = el('ul', 'items');
    if (!list.length) ul.append(el('li', 'it none', '일정이 없어요'));
    for (const t of list) {
      const li = el('li', 'it' + (t.missing ? ' miss' : ''));
      li.style.setProperty('--c', colorOf(t));
      li.append(el('span', 'bar'), el('span', 'nm', t.label || t.title), el('span', 'dd', ddayText(t, now)));
      ul.append(li);
    }
    day.append(dh, ul);
    frag.append(day);
  }
  root.replaceChildren(frag);
}

function renderCalendar(d) {
  const now = new Date();
  const todayKey = dayKey(now);
  const by = {};
  for (const m of d.month || []) (by[m.d] = by[m.d] || []).push(m);
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const start = new Date(first); start.setDate(1 - first.getDay());
  const weeks = Math.ceil((first.getDay() + new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()) / 7);
  const grid = el('div', 'grid');
  W.forEach((w, i) => grid.append(el('div', `dow s${i}`, w)));
  for (let i = 0; i < weeks * 7; i++) {
    const day = new Date(start); day.setDate(start.getDate() + i);
    const k = dayKey(day), wd = day.getDay();
    const cell = el('div', `cell s${wd}` + (day.getMonth() !== now.getMonth() ? ' out' : '') + (k === todayKey ? ' today' : ''));
    cell.append(el('span', 'n', String(day.getDate())));
    const items = by[k] || [];
    const dots = el('span', 'dots');
    for (const it of items.slice(0, 6)) {
      const dot = el('i'); dot.style.setProperty('--c', colorOf(it)); dots.append(dot);
    }
    items.slice(0, 3).forEach(it => {
      const ev = el('span', 'ev' + (it.done ? ' done' : ''), it.title);
      ev.style.setProperty('--c', colorOf(it));
      cell.append(ev);
    });
    cell.append(dots);
    grid.append(cell);
  }
  root.replaceChildren(el('div', 'cal-h', `${now.getMonth() + 1}월`), grid);
}


/* ───── 일간 기록: 공부 탭의 타임라인 (읽기 전용) ───── */
const DAY_SHIFT = 5 * 3600e3;                       // 공부 하루는 새벽 5시에 바뀜 (앱 · 서버와 같은 기준)
const MODES = { watch: null, p25: { focus: 25, rest: 5 }, p50: { focus: 50, rest: 10 } };
const spent = sec => { const m = Math.floor(sec / 60), h = Math.floor(m / 60); return h ? (m % 60 ? `${h}시간 ${m % 60}분` : `${h}시간`) : `${m}분`; };
const clock = iso => { const x = new Date(iso); return `${pad(x.getHours())}:${pad(x.getMinutes())}`; };
const hms = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600); return (h ? `${h}:` : '') + `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const subjColor = c => (c && /^#[0-9A-Fa-f]{6}$/.test(c) ? c : 'var(--faint)');

let recData = null, recDay = null;     // recDay: 보고 있는 날짜 (null = 오늘)
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const shiftDay = (key, n) => { const x = new Date(`${key}T12:00:00`); x.setDate(x.getDate() + n); return dayKey(x); };

function renderRecord(d) {
  recData = d;
  const now = new Date();
  const isToday = d.day === d.today;
  const t = isToday ? d.timer : null;
  const liveOn = !!(t && t.phase === 'focus' && t.running && t.segStart && t.sessStart);
  const segs = (d.sessions || []).map(s => ({ a: new Date(s.start), b: new Date(s.end), c: s.c, name: s.subject || '과목 없음', sec: s.seconds }));
  if (liveOn) segs.push({ a: new Date(t.sessStart), b: now, c: d.timerColor, name: t.label || t.subject || '공부 중', live: true });
  const liveSec = liveOn ? Math.floor(((t.acc || 0) + now.getTime() - t.segStart) / 1000) : 0;
  const sec = (d.total || 0) + liveSec;
  const goal = d.goal || 0;

  // 날짜 줄: ‹ 12월 15일 (화) ›  (오늘이면 › 는 막고, 다른 날이면 오늘로 돌아가는 버튼)
  const dt = new Date(`${d.day}T12:00:00`);
  const nav = el('div', 'rnav');
  const prev = el('button', 'rbtn', '‹'); prev.type = 'button'; prev.setAttribute('aria-label', '전날');
  const next = el('button', 'rbtn', '›'); next.type = 'button'; next.setAttribute('aria-label', '다음 날'); next.disabled = isToday;
  prev.onclick = () => gotoDay(shiftDay(d.day, -1));
  next.onclick = () => gotoDay(shiftDay(d.day, 1) >= d.today ? null : shiftDay(d.day, 1));
  const label = el('span', 'rdate' + (isToday ? ' today' : ''), `${isToday ? '오늘 · ' : ''}${dt.getMonth() + 1}월 ${dt.getDate()}일 (${WD[dt.getDay()]})`);
  nav.append(prev, label, next);
  if (!isToday) { const back = el('button', 'rback', '오늘'); back.type = 'button'; back.onclick = () => gotoDay(null); nav.append(back); }

  const total = el('p', 'total', spent(sec) || '0분');
  const head = el('div', 'thead'); head.append(total, el('span', 'goal-txt', goal ? `목표 ${spent(goal)}` : ''));
  const bar = el('div', 'goal'), fill = el('i'); fill.style.width = goal ? `${Math.min(100, sec / goal * 100)}%` : '0'; bar.append(fill);

  // 타임라인: 기본 08시 ~ 다음 날 02시, 기록이 있으면 넓힘 (공부 탭과 같음). 지금 선은 오늘만
  const mid = new Date(`${d.day}T00:00:00`).getTime();
  const toH = x => (x.getTime() - mid) / 3.6e6;
  const nowH = toH(now);
  let lo = 8, hi = 26;
  if (isToday) { lo = Math.min(lo, Math.floor(nowH)); hi = Math.max(hi, Math.floor(nowH) + 1); }
  for (const g of segs) { lo = Math.min(lo, Math.floor(toH(g.a))); hi = Math.max(hi, Math.ceil(toH(g.b))); }
  lo = Math.max(5, lo); hi = Math.min(29, hi);
  const ol = el('ol', 'timeline');
  for (let hr = lo; hr < hi; hr++) {
    const row = el('li', 'tl-row' + (hr % 6 === 0 ? ' dash' : ''));
    const track = el('span', 'tl-track');
    for (const g of segs) {
      const a = Math.max(toH(g.a), hr), b = Math.min(toH(g.b), hr + 1);
      if (b <= a || (b - a < 1 / 60 && !g.live)) continue;
      const i = el('i', 'tl-seg' + (g.live ? ' live' : ''));
      i.style.cssText = `--c:${subjColor(g.c)};left:${(a - hr) * 100}%;width:${Math.max(2.5, (b - a) * 100)}%`;
      i.title = `${g.name} · ${clock(g.a)}–${clock(g.b)}`;
      track.append(i);
    }
    if (isToday && nowH >= hr && nowH < hr + 1) { const n = el('b', 'tl-now'); n.style.left = `${(nowH - hr) * 100}%`; track.append(n); }
    row.append(el('span', 'tl-h', hr < 24 ? String(hr) : pad(hr - 24)), track);
    ol.append(row);
  }

  // 과목별 합계
  const by = new Map();
  for (const g of segs) { const cur = by.get(g.name) || { sec: 0, c: g.c }; cur.sec += g.live ? Math.floor((g.b - g.a) / 1000) : g.sec; by.set(g.name, cur); }
  const subs = el('ul', 'subs');
  for (const [name, v] of [...by].sort((x, y) => y[1].sec - x[1].sec)) {
    if (v.sec < 60) continue;
    const li = el('li', 'sub');
    li.style.setProperty('--c', subjColor(v.c));
    li.append(el('span', 'bar'), el('span', 'nm', name), el('span', 'dd', spent(v.sec)));
    subs.append(li);
  }
  const frag = document.createDocumentFragment();
  frag.append(nav, head, bar, ol);
  if (subs.children.length) frag.append(subs);
  root.replaceChildren(frag);
}
function gotoDay(key) { recDay = key; recData = null; loadRecord(); }
document.addEventListener('keydown', e => {
  if (VIEW !== 'record' || !recData) return;
  if (e.key === 'ArrowLeft') gotoDay(shiftDay(recData.day, -1));
  else if (e.key === 'ArrowRight' && recData.day !== recData.today) { const n = shiftDay(recData.day, 1); gotoDay(n >= recData.today ? null : n); }
});
async function loadRecord() {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(KEY)) { note('주소에 위젯 열쇠가 없어요 · /embed?key=위젯열쇠'); return; }
  try {
    const d = await rpc('dday_svc_study_day', { p_key: KEY, p_day: recDay });
    if (!d) { note('위젯 주소가 바뀌었어요. 설정에서 임베드 주소를 다시 복사해 주세요'); return; }
    renderRecord(d);
  } catch (e) {
    if (!root.firstChild) note('불러오지 못했어요');
  }
}
setInterval(() => { if (VIEW === 'record' && recData) renderRecord(recData); }, 30e3);   // 지금 선과 공부 중 막대를 움직임

/* ───── 타이머: 켜고 끄기 (타이머 열쇠가 있어야 함) ───── */
// 앱 공부 탭의 타이머와 같은 상태(보드의 study_timer)를 읽고 써서, 어디서 켜도 같은 타이머가 이어진다
const MIN_SAVE = 60, WATCH_MAX = 12 * 3600e3;
const NEW_TIMER = { mode: 'p25', phase: 'idle', running: false, segStart: null, acc: 0, sessStart: null, subject: '', taskId: null, planId: null, label: '', updatedAt: 0 };
let tm = { ...NEW_TIMER }, subjects = {}, todaySec = 0, tmMsg = '', busy = false, tmReady = false;
const isPomo = () => tm.mode !== 'watch';
const lenOf = () => (isPomo() ? (tm.phase === 'rest' ? MODES[tm.mode].rest : MODES[tm.mode].focus) * 60e3 : WATCH_MAX);
const elapsedOf = (now = Date.now()) => (tm.acc || 0) + (tm.running && tm.segStart ? now - tm.segStart : 0);
const sessionId = ms => `tm-${Math.round(ms).toString(36)}`;
const call = (fn, args) => rpc(fn, args);

async function saveState() {
  tm.updatedAt = Date.now();
  try {
    const r = await call('dday_svc_timer_set', { p_key: KEY, p_state: tm });
    if (r && Number(r.updatedAt) > tm.updatedAt) tm = { ...NEW_TIMER, ...r };   // 다른 곳에서 더 늦게 바꿨으면 그쪽이 이김
    return true;
  } catch { tmMsg = '저장하지 못했어요. 잠시 후 다시 눌러 주세요'; return false; }
}
// 공부 하나를 기록 (같은 id는 한 번만 들어가서 앱과 겹쳐도 괜찮음). 1분 미만은 기록하지 않음
async function saveSession(endMs, focusMs) {
  const sec = Math.round(focusMs / 1000);
  if (sec < MIN_SAVE) return { ok: true, sec };
  const startMs = tm.sessStart || endMs - focusMs;
  try {
    await call('dday_svc_study_add', { p_key: KEY, p_session: {
      id: sessionId(startMs), subject: tm.subject || '', taskId: tm.taskId || null, planId: tm.planId || null,
      startedAt: new Date(startMs).toISOString(), endedAt: new Date(endMs).toISOString(), seconds: sec } });
    return { ok: true, sec };
  } catch (e) {
    if (/invalid_session/.test(e.message)) return { ok: true, sec: 0 };   // 서버가 받지 않는 기록은 버림
    tmMsg = '공부 기록을 저장하지 못했어요. 잠시 후 다시 눌러 주세요';
    return { ok: false, sec };
  }
}
const toIdle = () => Object.assign(tm, { phase: 'idle', running: false, segStart: null, acc: 0, sessStart: null });

async function startTimer() {
  if (busy || tm.phase !== 'idle') return;
  busy = true; tmMsg = '';
  const mode = selMode, subject = selSubject;
  const now = Date.now();
  Object.assign(tm, { mode, subject, label: '', taskId: null, planId: null, phase: 'focus', running: true, acc: 0, segStart: now, sessStart: now });
  if (!(await saveState())) { toIdle(); tm.updatedAt = 0; }       // 못 올렸으면 시작하지 않은 걸로
  busy = false; paintTimer();
}
async function stopTimer() {
  if (busy || tm.phase === 'idle') return;
  busy = true; tmMsg = '';
  if (tm.phase === 'focus') {
    const r = await saveSession(Date.now(), elapsedOf());
    if (!r.ok) { busy = false; paintTimer(); return; }
    tmMsg = r.sec >= MIN_SAVE ? `${spent(r.sec)} 기록했어요` : '1분이 안 돼서 기록하지 않았어요';
    todaySec += r.sec >= MIN_SAVE ? r.sec : 0;
  }
  toIdle(); await saveState();
  busy = false; paintTimer();
}
// 1초마다: 시간이 다 된 단계를 넘김 (창을 닫아 둔 사이 지난 단계도 끝 시각 기준으로 정리)
async function advance() {
  if (busy || tm.phase === 'idle' || !tm.running) return;
  const now = Date.now();
  let moved = false;
  for (let guard = 0; guard < 4 && tm.running; guard++) {
    const len = lenOf();
    if (elapsedOf(now) < len) break;
    const endMs = tm.segStart + (len - (tm.acc || 0));
    if (tm.phase === 'focus') {
      busy = true;
      const r = await saveSession(endMs, len);
      busy = false;
      if (!r.ok) return paintTimer();
      todaySec += r.sec >= MIN_SAVE ? r.sec : 0;
      if (isPomo()) Object.assign(tm, { phase: 'rest', acc: 0, segStart: endMs, sessStart: null });
      else toIdle();
    } else toIdle();
    moved = true;
  }
  if (moved) { await saveState(); paintTimer(); }
}

async function pollTimer() {
  if (busy) return;
  try {
    const r = await call('dday_svc_timer', { p_key: KEY });
    subjects = r.subjects || {};
    const remote = r.timer && typeof r.timer === 'object' ? r.timer : null;
    if (remote && Number(remote.updatedAt) > (tm.updatedAt || 0)) tm = { ...NEW_TIMER, ...remote };
    // 오늘 시간은 서버가 센 것 + 이 창에서 방금 끝낸 것 (서버가 이미 센 뒤라면 서버 값이 맞음)
    todaySec = r.today || 0;
    tmReady = true; tmMsg = tmMsg === '불러오지 못했어요' ? '' : tmMsg;
  } catch (e) {
    if (/invalid_key/.test(e.message)) { note('타이머 주소가 바뀌었어요. 설정에서 타이머 주소를 다시 복사해 주세요'); tmReady = false; return; }
    if (!tmReady) { note('불러오지 못했어요'); return; }
  }
  paintTimer();
}

let tmBuiltKey = null;
// 상태가 바뀐 때만 다시 그림 (쉬는 중 고른 종류 · 과목이 15초 갱신에 되돌아가지 않게)
function paintTimer() {
  if (!tmReady) return;
  const k = [tm.phase, tm.running, tm.updatedAt, tm.mode, tm.subject, Object.keys(subjects).join()].join('|');
  if (k !== tmBuiltKey) { tmBuiltKey = k; buildTimer(); }
  const m = document.getElementById('tmMsg'); if (m) { m.textContent = tmMsg; m.hidden = !tmMsg; }
  const now = Date.now();
  const idle = tm.phase === 'idle';
  const live = !idle && tm.running;
  const box = document.getElementById('tmBox');
  box.classList.toggle('on', live);
  box.classList.toggle('rest', tm.phase === 'rest');
  box.style.setProperty('--c', subjColor(subjects[tm.subject]));
  const t = document.getElementById('tmTime');
  if (t) t.textContent = hms(isPomo() ? Math.max(0, lenOf() - elapsedOf(now)) : elapsedOf(now));
  const focusSec = tm.phase === 'focus' && live ? Math.floor(elapsedOf(now) / 1000) : 0;
  document.getElementById('tmToday').textContent = `오늘 ${spent(todaySec + focusSec) || '0분'}`;
}

// 시작 전에 고르는 값 (상태가 새로 바뀔 때만 서버 값으로 다시 맞춤)
let selMode = 'p25', selSubject = '', selFor = -1;
const MODE_ITEMS = [{ v: 'watch', t: '스톱워치' }, { v: 'p25', t: '뽀모도로 25분' }, { v: 'p50', t: '뽀모도로 50분' }];
let closeMenu = () => {};
// 칩을 누르면 그 안의 글자 요소가 새로 그려져 e.target이 떨어져 나가므로, 누른 경로로 안쪽인지 판단
document.addEventListener('click', e => { if (!e.composedPath().some(n => n.classList && (n.classList.contains('tm-chips') || n.classList.contains('tm-panel')))) closeMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

// 눌러서 고르는 작은 목록 (브라우저 기본 드롭다운 대신). 작은 블록에서 잘리지 않게 아래로 펼침
function chooserRow(menus) {
  const chips = el('div', 'tm-chips'), panel = el('div', 'tm-panel');
  panel.hidden = true; panel.setAttribute('role', 'listbox');
  let open = null;
  const paintChips = () => menus.forEach((m, i) => {
    const it = m.items.find(x => x.v === m.get()) || m.items[0];
    const b = m.btn;
    b.replaceChildren(...(it.c ? [Object.assign(el('i', 'dot'), { style: `background:${it.c}` })] : []), el('span', 'ct', it.t), el('i', 'car'));
    b.setAttribute('aria-expanded', String(open === i));
    b.classList.toggle('open', open === i);
  });
  const show = () => {
    panel.hidden = open == null;
    if (open == null) { paintChips(); return; }
    const m = menus[open];
    panel.replaceChildren(...m.items.map(it => {
      const o = el('button', 'tm-opt' + (it.v === m.get() ? ' sel' : ''));
      o.type = 'button'; o.setAttribute('role', 'option'); o.setAttribute('aria-selected', String(it.v === m.get()));
      if (it.c) o.append(Object.assign(el('i', 'dot'), { style: `background:${it.c}` }));
      o.append(el('span', null, it.t));
      o.onclick = () => { m.set(it.v); open = null; show(); };
      return o;
    }));
    paintChips();
  };
  menus.forEach((m, i) => {
    m.btn = el('button', 'tm-chip'); m.btn.type = 'button';
    m.btn.setAttribute('aria-haspopup', 'listbox'); m.btn.setAttribute('aria-label', m.label);
    m.btn.onclick = () => { open = open === i ? null : i; show(); };
    chips.append(m.btn);
  });
  closeMenu = () => { if (open != null) { open = null; show(); } };
  paintChips();
  return [chips, panel];
}

function buildTimer() {
  if (selFor !== tm.updatedAt) { selMode = tm.mode in MODES ? tm.mode : 'p25'; selSubject = tm.subject || ''; selFor = tm.updatedAt; }
  if (selSubject && !(selSubject in subjects)) selSubject = '';
  const idle = tm.phase === 'idle';
  const box = el('div', 'tm'); box.id = 'tmBox';
  if (idle) {
    const subItems = [{ v: '', t: '과목 없음' }, ...Object.keys(subjects).sort((a, b) => a.localeCompare(b, 'ko')).map(n => ({ v: n, t: n, c: subjColor(subjects[n]) }))];
    const [chips, panel] = chooserRow([
      { label: '타이머 종류', items: MODE_ITEMS, get: () => selMode, set: v => { selMode = v; } },
      { label: '과목', items: subItems, get: () => selSubject, set: v => { selSubject = v; } },
    ]);
    const go = el('button', 'tm-btn go', '시작'); go.type = 'button'; go.onclick = startTimer;
    box.append(chips, panel, go);
  } else {
    const what = tm.phase === 'rest' ? '휴식' : (tm.label || tm.subject || '');
    if (what) box.append(el('p', 'tm-what', what));
    const time = el('p', 'tm-time'); time.id = 'tmTime';
    const stop = el('button', 'tm-btn', tm.phase === 'rest' ? '휴식 건너뛰기' : '끝내기'); stop.type = 'button'; stop.onclick = stopTimer;
    box.append(time, stop);
  }
  const today = el('p', 'tm-today'); today.id = 'tmToday';
  const msg = el('p', 'tm-msg'); msg.id = 'tmMsg'; msg.setAttribute('role', 'status'); msg.hidden = true;
  root.replaceChildren(box, today, msg);
}
function startTimerView() {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(KEY)) { note('타이머 주소가 아니에요 · 설정 → 위젯에서 타이머 주소를 만들어 복사해 주세요'); return; }
  pollTimer();
  setInterval(() => { advance(); paintTimer(); }, 1000);
  setInterval(pollTimer, 15e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollTimer(); });
}

async function load() {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(KEY)) { note('주소에 위젯 열쇠가 없어요 · /embed?key=위젯열쇠'); return; }
  let d;
  try {
    const res = await fetch(`${WIDGET_URL}?k=${encodeURIComponent(KEY)}`, { cache: 'no-store' });
    d = await res.json();
    if (!res.ok || d.error) { note(d && d.error === 'not_found' ? '위젯 주소가 바뀌었어요. 설정에서 임베드 주소를 다시 복사해 주세요' : '잠시 후 다시 시도해요'); return; }
  } catch {
    if (!root.firstChild) note('불러오지 못했어요');   // 이미 보이던 게 있으면 그대로 둔다
    return;
  }
  ({ calendar: renderCalendar, list: renderList })[VIEW](d);
}

if (VIEW === 'timer') startTimerView();
else {
  const reload = VIEW === 'record' ? loadRecord : load;
  reload();
  setInterval(reload, 5 * 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reload(); });
}
