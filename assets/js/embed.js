// 노션 임베드: /embed?key=<위젯 열쇠>[&view=list|calendar|study][&theme=light|dark]
// 폰 위젯과 같은 읽기 전용 주소(위젯 열쇠)로 다가오는 일정만 보여 준다. 열쇠는 위젯과 같아서 새로 만들면 막힌다.
import { WIDGET_URL } from './api.js';

const q = new URLSearchParams(location.search);
const KEY = (q.get('key') || q.get('k') || '').trim();
const VIEW = ['calendar', 'study'].includes(q.get('view')) ? q.get('view') : 'list';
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


/* ───── 공부: 타이머 + 오늘 기록 ───── */
const MODES = { watch: null, p25: { focus: 25, rest: 5 }, p50: { focus: 50, rest: 10 } };
let tick = null;
const spent = sec => { const m = Math.floor(sec / 60), h = Math.floor(m / 60); return h ? (m % 60 ? `${h}시간 ${m % 60}분` : `${h}시간`) : `${m}분`; };
const clock = iso => { const x = new Date(iso); return `${pad(x.getHours())}:${pad(x.getMinutes())}`; };
const hms = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600); return (h ? `${h}:` : '') + `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const STUDY_FALLBACK = '#7FA2EE';

// 지금 공부 중인 타이머: { label, color, rest, text(now), focusSec(now) } 또는 null
function liveTimer(d) {
  const t = d.study && d.study.timer;
  if (!t || t.phase === 'idle' || !t.running || !t.segStart) return null;
  const mode = MODES[t.mode], rest = t.phase === 'rest';
  const base = (t.acc || 0), start = t.segStart;
  const len = mode ? (rest ? mode.rest : mode.focus) * 60e3 : 0;
  return {
    rest,
    label: rest ? '쉬는 시간' : (t.label || t.subject || '공부 중'),
    color: rest ? null : (d.study.timerColor || null),
    over: now => !!mode && base + now - start >= len,        // 이미 끝남 (앱을 열면 정리됨)
    text: now => hms(mode ? len - (base + now - start) : base + now - start),
    focusSec: now => (rest ? 0 : Math.floor((base + now - start) / 1000)),
  };
}

function renderStudy(d) {
  clearInterval(tick);
  const st = d.study || {};
  const sessions = st.sessions || [];
  const lt = liveTimer(d);
  const goal = st.goal || 0;

  const timer = el('div', 'timer');
  const tl = el('span', 'tl'), tt = el('span', 'tt');
  timer.append(el('i', 'dot'), tl, tt);
  const total = el('p', 'total'), fill = el('i');
  const bar = el('div', 'goal'); bar.append(fill);
  const goalTxt = el('span', 'goal-txt');
  const head = el('div', 'thead'); head.append(total, goalTxt);

  // 과목별 합계 (오늘 끝낸 기록 기준)
  const by = new Map();
  for (const s of sessions) {
    const k = s.subject || '과목 없음';
    const cur = by.get(k) || { sec: 0, c: s.c };
    cur.sec += s.seconds; by.set(k, cur);
  }
  const subs = el('ul', 'subs');
  for (const [name, v] of [...by].sort((a, b) => b[1].sec - a[1].sec)) {
    const li = el('li', 'sub');
    li.style.setProperty('--c', colorOf({ c: v.c || STUDY_FALLBACK }));
    li.append(el('span', 'bar'), el('span', 'nm', name), el('span', 'dd', spent(v.sec)));
    subs.append(li);
  }
  const list = el('ul', 'recs');
  for (const s of sessions) {
    const li = el('li', 'rec');
    li.style.setProperty('--c', colorOf({ c: s.c || STUDY_FALLBACK }));
    li.append(el('span', 'bar'), el('span', 'rt', `${clock(s.start)}–${clock(s.end)}`), el('span', 'nm', s.subject || '과목 없음'), el('span', 'dd', spent(s.seconds)));
    list.append(li);
  }
  const frag = document.createDocumentFragment();
  frag.append(timer, head, bar);
  if (subs.children.length) frag.append(el('h3', 'sec', '과목별'), subs);
  frag.append(el('h3', 'sec', '오늘 기록'), sessions.length ? list : el('p', 'msg', '아직 공부 기록이 없어요'));
  root.replaceChildren(frag);

  const paint = () => {
    const now = Date.now();
    const live = lt && !lt.over(now) ? lt : null;
    timer.classList.toggle('on', !!live);
    timer.classList.toggle('rest', !!(live && live.rest));
    timer.style.setProperty('--c', colorOf({ c: (live && live.color) || STUDY_FALLBACK }));
    tl.textContent = live ? live.label : '쉬는 중';
    tt.textContent = live ? live.text(now) : '';
    const sec = (st.today || 0) + (live ? live.focusSec(now) : 0);
    total.textContent = spent(sec) || '0분';
    goalTxt.textContent = goal ? `목표 ${spent(goal)}` : '';
    fill.style.width = goal ? `${Math.min(100, sec / goal * 100)}%` : '0';
  };
  paint();
  if (lt) tick = setInterval(paint, 1000);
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
  ({ calendar: renderCalendar, study: renderStudy, list: renderList })[VIEW](d);
}

load();
setInterval(load, 5 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
