// 노션 임베드: /embed?key=<위젯 열쇠>[&view=list|calendar][&theme=light|dark]
// 폰 위젯과 같은 읽기 전용 주소(위젯 열쇠)로 다가오는 일정만 보여 준다. 열쇠는 위젯과 같아서 새로 만들면 막힌다.
import { WIDGET_URL } from './api.js';

const q = new URLSearchParams(location.search);
const KEY = (q.get('key') || q.get('k') || '').trim();
const VIEW = q.get('view') === 'calendar' ? 'calendar' : 'list';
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
  (VIEW === 'calendar' ? renderCalendar : renderList)(d);
}

load();
setInterval(load, 5 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
