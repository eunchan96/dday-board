// 앱 시작, 화면 구성, 이벤트 연결

import {
  state, subscribe, setPref, pull, saveTask, toggleDone, toggleStar, removeTask, undoRemove,
  createBoard, connect, disconnect, loadLms, lmsSync, lmsLogin, kcuConnect, kcuClear, setFeed, setToken, setOrigin, importBackup, exportBackup, canvasImport, storage,
} from './store.js';
import { parseCanvasData, summarize, bookmarkletSource, listenForCanvasData } from './canvas.js';
import { initPickers, setField, refreshPickLabels, setTimePresets, closePicker, pickerOpen, timeLabel, ALL_DAY } from './picker.js';
import { pushSupport, pushStatus, enablePush, disablePush, setLeads, testPush, LEAD_OPTIONS, DEFAULT_LEADS } from './push.js';
import { errText, api, CALENDAR_FEED_URL, WIDGET_URL } from './api.js';
import {
  $, $$, h, fmtDate, fmtDuration, fmtClock, subjectColor, setSubjects, startOfDay, addDays,
  startOfWeek, toDateInput, toTimeInput, DAY, isExam, isEvent, groupOf, timeRange, dday,
  semesterOf, semesterKey, semesterLabel, parseSemesterKey, semesterRange, taskSemesterKey, fmtSize, displayTitle,
  setSubjectColors, customColorOf, SUBJECT_PALETTE, setSubjectOrder, orderSubjects,
  setSubjectShorts, subjectShortOf, setEtcTypes, etcTypes, savedEtcTypes, ETC_DEFAULT_COLOR, VIDEO_TYPE, isLecture, hiddenInList,
} from './util.js';
import { renderList, renderCalendar, taskRow } from './views.js';
import {
  groupsSorted, groupById, currentGroupId, currentIds, activeGroupId, inScope, subjectInGroup, membersOf, membershipText, setMembers,
  addGroup, updateGroup, removeGroup, forgetMembers, applyServerGroups, ensureTerms, onGroupsChange, periodText, groupStart, ALL,
  implicitGroupIds, scopeValue, scopeIds, scopeLabel, scopeSub, isInactive, setInactive, isUnsorted, NONE,
} from './groups.js';
import { subjectPicker, taskSubjects, rememberSubject, customSubjects, setCustomSubjects, forgetSubject, addCustomSubject } from './subject-picker.js';
import { initScrollbar } from './scrollbar.js';
import { initUi, openChoice, confirmDialog } from './ui.js';
import { PROVIDERS, startLogin, finishLogin, callAs } from './account.js';
import { initStudy, onShowStudy, render as renderStudy, startFor, timerSummary, studySummary, fmtSpent, handleKey as studyKey, loadStudy, setFriendTab, friendsTab, onShowFriends, renderFriendsScreen, stopFromNotice } from './study.js';

const SYNC_INTERVAL = 30000;

// null/false를 걸러서 붙이기 (DOM의 append는 null을 "null" 글자로 넣는다)
const clean = kids => kids.flat().filter(k => k != null && k !== false);
const add = (el, ...kids) => el.append(...clean(kids));
const fill = (el, ...kids) => el.replaceChildren(...clean(kids));

/* ───── 화면 상태 (기기에만) ───── */
// 웹(넓은 화면): 설정 · 친구는 과제 창처럼 오른쪽에 뜨는 창. 폰(640px 이하)은 전체 화면
const wideMq = window.matchMedia('(min-width: 641px)');
const ui = {
  query: '',
  showDone: false,
  calMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  selectedDay: startOfDay(new Date()),
  editingId: null,
  kind: 'assignment',
  etcType: null,                                   // 기타 일정의 종류 id
  etcEdit: null,                                   // 기타 종류 추가 · 수정 중 { id|null, name, color }
  screen: null,                                    // 'friends' | 'settings' | null (일정 · 공부)
  settingsPage: null,                              // 설정 화면에서 열어 둔 항목 (null = 항목 고르는 첫 화면)
};
const SETTINGS_PAGES = { profile: '내 프로필', colors: '과목', lms: '학교 연동', push: '알림', widget: '위젯', ai: 'AI 연결', device: '이 기기', feedback: '피드백' };
const FRIEND_TITLES = { rank: '랭킹', list: '친구 목록', add: '친구 신청', me: '개인 설정' };

const isEmbedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
if (isEmbedded) document.body.classList.add('embed');

/* ───── 테마 ───── */
function applyTheme() {
  const t = state.prefs.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  // 폰의 위쪽 상태 표시줄 · 아래 내비게이션 바 색도 고른 화면에 맞춤 (자동이면 기기 설정대로)
  const metas = $$('meta[name="theme-color"]');
  const pick = { light: '#FFFFFF', dark: '#10141F' };
  metas.forEach((m, i) => m.setAttribute('content', pick[t] || (i === 0 ? pick.light : pick.dark)));
  $('meta[name="color-scheme"]')?.setAttribute('content', pick[t] ? t : 'light dark');
  const tp = $('#themePicker'); if (tp) tp.value = t === 'light' || t === 'dark' ? t : 'system';
}

/* ───── 분류 (학기 · 기간 · 넓은 의미의 과목) ───── */
// 분류만 적용한 과제 (통계, 과목 수, 다음 마감에 사용)
function scopedTasks() {
  const v = scopeValue();
  return v === 'all' ? state.tasks : state.tasks.filter(t => inScope(t, v));
}

function renderSemester() {
  const v = scopeValue();
  const btn = $('#scopeBtn');
  if (!btn) return;
  const sub = v === 'current' ? scopeSub('current') : '';
  fill(btn.querySelector('.scope-label'), h('b', null, scopeLabel(v)), sub && sub !== '모든 일정' ? h('small', null, sub) : null);
  btn.title = scopeSub(v);
  const tt = $('#topTitleText'); if (tt) tt.textContent = v === 'current' ? scopeSub('current') : scopeLabel(v);
  btn.setAttribute('aria-expanded', scopeOpen ? 'true' : 'false');
  const pop = $('#scopePop');
  pop.hidden = !scopeOpen;
  if (scopeOpen) {
    fill(pop,
      h('div', { class: 'scope-list', role: 'listbox', 'aria-label': '보기' }, scopeItems(setScope)),
      h('button', { type: 'button', class: 'scope-manage', onclick: () => { scopeOpen = false; renderSemester(); openSettings('colors'); } }, '분류 관리'));
  }
}

/* ───── 과목 색 (보드에 저장, 기기마다 같게) ───── */
const COLOR_KEY = 'ddayboard.colors';
let colorMap = (() => { try { return JSON.parse(storage.get(COLOR_KEY) || '{}') || {}; } catch { return {}; } })();
setSubjectColors(colorMap);
function applyColors(map) {
  colorMap = map && typeof map === 'object' ? map : {};
  setSubjectColors(colorMap);
  storage.set(COLOR_KEY, JSON.stringify(colorMap));
}
// 과목 순서 (보드에 저장)
const ORDER_KEY = 'ddayboard.subjectOrder';
let subjectOrder = (() => { try { return JSON.parse(storage.get(ORDER_KEY) || '[]') || []; } catch { return []; } })();
setSubjectOrder(subjectOrder);
function applyOrder(list) {
  subjectOrder = Array.isArray(list) ? list : [];
  setSubjectOrder(subjectOrder);
  storage.set(ORDER_KEY, JSON.stringify(subjectOrder));
}
// 과목 줄임말 · 기타 종류 (보드에 저장, 이 기기에도 기억해 두고 바로 그림)
const SHORT_KEY = 'ddayboard.subjectShort', ETC_KEY = 'ddayboard.etcTypes';
let shortMap = (() => { try { return JSON.parse(storage.get(SHORT_KEY) || '{}') || {}; } catch { return {}; } })();
setSubjectShorts(shortMap);
try { setEtcTypes(JSON.parse(storage.get(ETC_KEY) || '[]')); } catch { /* 처음 */ }
function applyShorts(map) {
  const next = map && typeof map === 'object' ? map : {};
  const changed = JSON.stringify(next) !== JSON.stringify(shortMap);
  shortMap = next; setSubjectShorts(next); storage.set(SHORT_KEY, JSON.stringify(next));
  return changed;
}
function applyEtc(list) {
  if (!Array.isArray(list)) return false;
  const changed = JSON.stringify(list) !== JSON.stringify(savedEtcTypes());
  setEtcTypes(list); storage.set(ETC_KEY, JSON.stringify(list));
  return changed;
}
async function saveShort(name, value) {
  const v = value.trim().slice(0, 10);
  if ((shortMap[name] || '') === (v === name ? '' : v)) return;
  const prev = shortMap;
  applyShorts(v && v !== name ? { ...shortMap, [name]: v } : Object.fromEntries(Object.entries(shortMap).filter(([k]) => k !== name)));
  renderAll();
  try { applyShorts(await api.setSubjectShort(state.code, name, v)); renderAll(); toast(v && v !== name ? `"${name}" 줄임말: ${v}` : `"${name}" 줄임말을 지웠어요`); }
  catch (e) { applyShorts(prev); renderAll(); renderSubjectEditor(); toast(errText(e)); }
}

async function loadColors() {
  if (!state.code) return;
  try {
    const prefs = (await api.subjectPrefs(state.code)) || {};
    const map = prefs.colors || {}, order = prefs.order || [];
    // 직접 추가한 과목: 보드 것 + 이 기기에만 있던 것(보드에 저장하기 전 버전에서 추가한 과목)을 합친다
    const server = Array.isArray(prefs.custom) ? prefs.custom : [];
    const local = customSubjects();
    const known = new Set(state.tasks.map(t => t.subject).filter(Boolean));
    const extra = local.filter(n => !server.includes(n) && !known.has(n));
    const custom = [...server, ...extra].slice(-100);
    const changedAny = JSON.stringify(map) !== JSON.stringify(colorMap) || JSON.stringify(order) !== JSON.stringify(subjectOrder)
      || JSON.stringify(custom) !== JSON.stringify(local);
    setCustomSubjects(custom);
    if (extra.length && state.tasks.length) api.setCustomSubjects(state.code, custom).catch(() => {});
    const groupsChanged = applyServerGroups(prefs.groups);
    applyColors(map); applyOrder(order);
    const extrasChanged = applyShorts(prefs.short) | applyEtc(prefs.etc);
    if (changedAny || groupsChanged || extrasChanged) { renderAll(); renderColors(); }
  } catch { /* 다음에 다시 */ }
}
// 설정 → 과목 목록: 고른 보기(지금 · 분류 · 전체)의 과목. 순서는 하나로 저장하고 보이는 과목끼리만 바꾼다
let colorScope = undefined;                       // 설정에서 보는 범위 (undefined = 위에서 고른 보기)
const settingsScope = () => (colorScope === undefined ? scopeValue() : colorScope);
function allSubjectNames() {
  const set = new Set(state.tasks.map(t => t.subject).filter(Boolean));
  for (const n of customSubjects()) set.add(n);
  return orderSubjects([...set]);
}
function settingsSubjects() {
  const v = settingsScope();
  // 설정에서는 쓰지 않는 과목도 보여 줌 (다시 켤 수 있게)
  const ids = scopeIds(v);
  const names = allSubjectNames().filter(n => v === NONE ? isUnsorted(n) : !ids || ids.some(id => subjectInGroup(n, id)));
  return { current: names, old: [] };
}
async function saveOrder(visible, focusName) {
  // 보이는 과목들의 자리에 새 순서를 끼워 넣어 전체 순서를 만든다
  const all = allSubjectNames();
  const set = new Set(visible);
  const queue = [...visible];
  const names = all.map(n => (set.has(n) ? queue.shift() : n));
  const prev = subjectOrder;
  applyOrder(names); renderAll(); renderColors();
  if (focusName) requestAnimationFrame(() => $(`#colorList [data-name="${CSS.escape(focusName)}"] .cr-grip`)?.focus());
  try { applyOrder(await api.setSubjectOrder(state.code, names)); }
  catch (e) { applyOrder(prev); renderAll(); renderColors(); toast(errText(e)); }
}
function moveSubject(name, dir) {
  const names = settingsSubjects().current;
  const i = names.indexOf(name), j = i + dir;
  if (i < 0 || j < 0 || j >= names.length) return;
  [names[i], names[j]] = [names[j], names[i]];
  saveOrder(names, name);
}

// 손잡이(⋮⋮)를 잡고 위아래로 끌어서 순서 바꾸기 — 마우스 · 터치 같은 방식 (pointer 이벤트)
function startDrag(e, grip) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  const list = $('#colorList .cr-current');
  const rows = [...list.querySelectorAll(':scope > .color-row')];
  const row = grip.closest('.color-row');
  const from = rows.indexOf(row);
  if (from < 0 || rows.length < 2) return;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  const items = rows.map(r => ({ el: r, top: r.offsetTop, h: r.offsetHeight }));
  const span = items[from].h;
  const listY = () => list.getBoundingClientRect().top;
  const startY = e.clientY - listY();
  let to = from, lastY = e.clientY, raf = 0;
  row.classList.add('dragging');
  list.classList.add('sorting');

  const layout = () => {
    const dy = (lastY - listY()) - startY;
    const lo = -items[from].top, hi = items[items.length - 1].top + items[items.length - 1].h - items[from].top - span;
    const d = Math.max(lo, Math.min(hi, dy));
    row.style.transform = `translateY(${d}px)`;
    const center = items[from].top + d + span / 2;
    to = 0;
    items.forEach((it, i) => { if (i !== from && it.top + it.h / 2 < center) to++; });
    items.forEach((it, i) => {
      if (i === from) return;
      const shift = from < to && i > from && i <= to ? -span : to < from && i >= to && i < from ? span : 0;
      it.el.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };
  // 화면 위 · 아래 끝에 가까우면 저절로 스크롤 (설정은 이제 창이 아니라 화면)
  const edge = () => {
    raf = 0;
    const v = lastY < 120 ? -8 : lastY > window.innerHeight - 130 ? 8 : 0;
    if (v) { window.scrollBy(0, v); layout(); raf = requestAnimationFrame(edge); }
  };
  const move = ev => { lastY = ev.clientY; layout(); if (!raf) raf = requestAnimationFrame(edge); };
  const end = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', end);
    grip.removeEventListener('pointercancel', end);
    cancelAnimationFrame(raf);
    list.classList.remove('sorting');
    row.classList.remove('dragging');
    items.forEach(it => { it.el.style.transform = ''; });
    if (to === from) return;
    const names = rows.map(r => r.dataset.name);
    const [n] = names.splice(from, 1);
    names.splice(to, 0, n);
    saveOrder(names, n);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

async function setColor(name, color) {
  const prev = colorMap;
  const next = { ...colorMap };
  if (color) next[name] = color; else delete next[name];
  applyColors(next); renderAll(); renderColors();
  try { applyColors(await api.setSubjectColor(state.code, name, color)); }
  catch (e) { applyColors(prev); renderAll(); renderColors(); toast(errText(e)); }
}
const RESET_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 9.5a5.5 5.5 0 1 1 1.6 4.4"/><path d="M4 5v4.5h4.5"/></svg>';
const GRIP_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="7.5" cy="5.5" r="1.3"/><circle cx="12.5" cy="5.5" r="1.3"/><circle cx="7.5" cy="10" r="1.3"/><circle cx="12.5" cy="10" r="1.3"/><circle cx="7.5" cy="14.5" r="1.3"/><circle cx="12.5" cy="14.5" r="1.3"/></svg>';
const EDIT_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.8 4.2l3 3L7.5 15.5l-3.7.7.7-3.7z"/><path d="M11 6l3 3"/></svg>';
const TRASH_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 9.5h6.6L14 6"/></svg>';
const iconBtn = (svg, label, onclick, cls = '') => {
  const b = h('button', { type: 'button', class: `btn icon ghost sm-icon ${cls}`, title: label, 'aria-label': label, onclick });
  b.innerHTML = svg;
  return b;
};
let colorOpen = null;                             // 편집 창을 연 과목

// 설정 → 과목: 과목 목록 (손잡이로 순서, 누르면 편집 창)
function renderColors() {
  renderGroupsEditor();
  const scopeSel = $('#colorScope');
  if (scopeSel) {
    scopeSel.replaceChildren(
      h('option', { value: 'current' }, '지금'),
      ...groupsSorted().map(g => h('option', { value: g.id }, g.name)),
      h('option', { value: NONE }, '미분류'),
      h('option', { value: 'all' }, '전체'));
    scopeSel.value = settingsScope();
  }
  const { current } = settingsSubjects();
  const row = name => {
    const off = isInactive(name);
    let grip = null;
    if (current.length > 1) {
      grip = h('button', {
        type: 'button', class: 'cr-grip', title: '끌어서 순서 바꾸기',
        'aria-label': `${name} 순서 바꾸기 (위 · 아래 화살표 키)`,
        onpointerdown: e => startDrag(e, grip),
        onkeydown: e => {
          if (e.key === 'ArrowUp') { e.preventDefault(); moveSubject(name, -1); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); moveSubject(name, 1); }
        },
      });
      grip.innerHTML = GRIP_SVG;
    }
    return h('div', { class: `set-row stack color-row${off ? ' off' : ''}`, style: { '--c': String(subjectColor(name)) }, dataset: { name } },
      h('div', { class: 'cr-head' },
        grip,
        h('button', { type: 'button', class: 'cr-name', title: '과목 수정', onclick: () => openSubjectEditor(name) },
          h('i', { class: 'cr-dot' }),
          h('span', { class: 'cr-title' }, name),
          h('span', { class: `cr-groups${membersOf(name).length ? '' : ' auto'}` }, off ? '쓰지 않음' : membershipText(name)))));
  };
  fill($('#colorList'),
    current.length ? h('div', { class: 'cr-current' }, current.map(row))
      : h('p', { class: 'help pad' }, settingsScope() === NONE ? '미분류 과목이 없어요.' : '이 분류에는 아직 과목이 없어요.'),
    h('div', { class: 'set-row grp-add-row' }, h('button', { type: 'button', class: 'btn sm ghost grp-add', onclick: () => openSubjectEditor(null) }, '+ 과목 추가')));
  if ($('#subjectDialog')?.open) renderSubjectEditor();
}

/* ───── 과목 편집 창: 색 · 분류 · 쓰기/안 쓰기 · 삭제 ───── */
// name이 null이면 새 과목 만들기
let newSubject = null;                            // { members: [...] } 새로 만들 때 고른 분류
function openSubjectEditor(name) {
  colorOpen = name;
  if (name == null) {
    const v = settingsScope();
    const g = groupById(v) ? v : v === 'current' ? currentGroupId() : null;
    newSubject = { members: g ? [g] : [] };
  } else newSubject = null;
  renderSubjectEditor();
  const d = $('#subjectDialog');
  if (!d.open) d.showModal();
  if (name == null) requestAnimationFrame(() => $('#sdName')?.focus());
}
async function renameSubject(from, to) {
  try {
    await api.renameSubject(state.code, from, to);
    // 줄임말도 새 이름으로 옮김
    const short = subjectShortOf(from);
    if (short) {
      await api.setSubjectShort(state.code, from, '').catch(() => {});
      if (!subjectShortOf(to)) await api.setSubjectShort(state.code, to, short).catch(() => {});
    }
    colorOpen = to;
    if (state.prefs.subject === from) state.prefs.subject = to;
    await Promise.all([pull(), loadColors()]);
    loadStudy();
    renderAll(); renderColors();
    toast(`"${from}" → "${to}"로 바꿨어요`);
  } catch (e) { toast(errText(e)); renderSubjectEditor(); }
}
function renderSubjectEditor() {
  const isNew = colorOpen == null;
  const name = colorOpen || '';
  const known = allSubjectNames();
  const cur = isNew ? 'var(--pencil-2)' : String(subjectColor(name)).toUpperCase();
  const members = isNew ? newSubject.members : membersOf(name);
  const always = members.includes(ALL);
  const implicit = isNew || members.length ? [] : implicitGroupIds(name);
  const setM = ids => {
    if (!isNew) { setMembers(name, ids); return; }
    newSubject.name = $('#sdName')?.value || '';
    newSubject.members = ids.includes(ALL) ? [ALL] : ids;
    renderSubjectEditor();
  };
  const toggleMember = (id, on) => {
    const base = (members.length ? members : implicit).filter(x => x !== ALL);
    setM(on ? [...base, id] : base.filter(x => x !== id));
  };
  const removable = !isNew && !state.tasks.some(t => t.subject === name) && customSubjects().includes(name);
  const d = $('#subjectDialog');
  d.style.setProperty('--c', cur);

  // 이름: 새 과목은 적고 '추가', 있는 과목은 바꾸고 Enter/칸 밖으로 나가면 이름 바꾸기
  const nameIn = h('input', { type: 'text', id: 'sdName', class: 'sd-name', maxlength: 40, value: isNew ? (newSubject.name || '') : name, placeholder: '과목 이름', 'aria-label': '과목 이름', autocomplete: 'off' });
  const msg = h('p', { class: 'msg err sd-msg', role: 'status' });
  const commitName = () => {
    const to = nameIn.value.trim();
    if (isNew || !to || to === name) { if (!to) nameIn.value = name; return; }
    renameSubject(name, to);
  };
  const create = () => {
    const n = nameIn.value.trim();
    if (!n) { msg.textContent = '과목 이름을 적어 주세요'; nameIn.focus(); return; }
    if (known.includes(n)) { msg.textContent = '이미 있는 과목이에요'; nameIn.select(); return; }
    const ms = newSubject.members;
    addCustomSubject(n);
    if (ms.length) setMembers(n, ms); else forgetMembers(n);
    colorOpen = n; newSubject = null;
    renderAll(); renderColors();
    toast(`"${n}" 과목을 추가했어요`);
  };
  nameIn.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (isNew) create(); else nameIn.blur(); }
  });
  if (!isNew) nameIn.addEventListener('change', commitName);
  fill($('#sdTitleWrap'), h('i', { class: 'sd-dot' }), nameIn);

  fill($('#sdBody'),
    msg,
    isNew ? null : h('section', { class: 'sd-sec' },
      h('h4', null, '색', customColorOf(name) ? iconBtn(RESET_SVG, '기본 색으로', () => setColor(name, null)) : null),
      h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': `${name} 색` },
        SUBJECT_PALETTE.map(c => h('button', {
          type: 'button', class: 'swatch', role: 'radio', 'aria-checked': cur === c.toUpperCase() ? 'true' : 'false',
          style: { '--s': c }, 'aria-label': `색 ${c}`, onclick: () => setColor(name, c),
        })))),
    isNew ? null : (() => {
      const inp = h('input', { type: 'text', class: 'sd-short', maxlength: 10, value: subjectShortOf(name), placeholder: name.slice(0, 4), 'aria-label': `${name} 줄임말`, autocomplete: 'off' });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); inp.blur(); } });
      inp.addEventListener('change', () => saveShort(name, inp.value));
      return h('section', { class: 'sd-sec sd-row' },
        h('div', null, h('h4', null, '줄임말'), h('p', { class: 'sd-note' }, '캘린더 · 위젯처럼 좁은 곳에서 대신 써요')),
        inp);
    })(),
    h('section', { class: 'sd-sec' },
      h('h4', null, '분류', h('span', { class: 'sd-note' }, !isNew && !members.length ? (implicit.length ? '마감 날짜로 정해짐' : '미분류') : '')),
      h('div', { class: 'sd-groups' },
        groupsSorted().map(g => h('label', { class: 'sd-check' },
          h('input', { type: 'checkbox', checked: always || members.includes(g.id) || implicit.includes(g.id), disabled: always, onchange: e => toggleMember(g.id, e.target.checked) }),
          h('span', null, g.name), h('small', null, periodText(g)))),
        h('label', { class: 'sd-check always' },
          h('input', { type: 'checkbox', checked: always, onchange: e => setM(e.target.checked ? [ALL] : []) }),
          h('span', null, '모든 분류에 항상')))),
    isNew ? null : h('section', { class: 'sd-sec sd-row' },
      h('div', null, h('h4', null, '쓰는 중'), h('p', { class: 'sd-note' }, '끄면 "지금" 보기와 과목 고르기에서 숨겨요')),
      h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: !isInactive(name), 'aria-label': '쓰는 중', onchange: e => setInactive(name, !e.target.checked) })));
  const del = $('#sdDelete');
  del.hidden = !removable;
  del.onclick = () => {
    forgetSubject(name); forgetMembers(name); applyOrder(subjectOrder.filter(n => n !== name));
    d.close(); renderAll(); renderColors(); toast(`"${name}" 과목을 삭제했어요`);
  };
  const add = $('#sdAdd');
  add.hidden = !isNew;
  add.onclick = create;
}

/* ───── 설정 → 과목: 분류 만들기 · 수정 · 삭제 ───── */
let groupEdit = null;                              // { id|null, name, start, end }
function renderGroupsEditor() {
  const box = $('#groupList');
  if (!box) return;
  const now = new Set(currentIds());
  const editor = g => {
    const name = h('input', { type: 'text', maxlength: 30, value: g.name || '', placeholder: '이름 (예: 2026년 2학기, ADsP)', 'aria-label': '분류 이름' });
    const start = h('input', { type: 'date', value: g.start || '', 'aria-label': '시작 날짜' });
    const end = h('input', { type: 'date', value: g.end || '', 'aria-label': '끝 날짜' });
    const msg = h('p', { class: 'msg err', role: 'status' });
    const save = () => {
      const n = name.value.trim();
      if (!n) { msg.textContent = '이름을 적어 주세요'; name.focus(); return; }
      if ((start.value && !end.value) || (!start.value && end.value)) { msg.textContent = '기간은 시작 · 끝을 함께 정하거나 둘 다 비워 두세요'; return; }
      if (start.value && end.value < start.value) { msg.textContent = '끝 날짜가 시작보다 빨라요'; return; }
      const f = { name: n, start: start.value || null, end: end.value || null };
      if (g.id) updateGroup(g.id, f); else addGroup(f);
      groupEdit = null; renderAll(); renderColors();
    };
    name.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } });
    requestAnimationFrame(() => name.focus());
    return h('div', { class: 'set-row stack grp-edit' },
      name,
      h('div', { class: 'grp-dates' }, start, h('span', null, '~'), end),
      h('p', { class: 'grp-hint' }, '기간이 없으면 비워 두세요'),
      msg,
      h('div', { class: 'grp-actions' },
        h('button', { type: 'button', class: 'btn sm', onclick: () => { groupEdit = null; renderColors(); } }, '취소'),
        h('button', { type: 'button', class: 'btn sm primary', onclick: save }, g.id ? '저장' : '추가')));
  };
  const rows = groupsSorted().map(g => groupEdit && groupEdit.id === g.id ? editor(groupEdit) : h('div', { class: 'set-row grp-row' },
    h('div', { class: 'set-text' },
      h('b', null, g.name, now.has(g.id) ? h('span', { class: 'grp-now', title: '"지금" 보기에 들어 있어요' }, '지금') : null),
      h('span', { class: 'set-sub' }, periodText(g))),
    iconBtn(EDIT_SVG, `${g.name} 수정`, () => { groupEdit = { ...g }; renderColors(); }),
    iconBtn(TRASH_SVG, `${g.name} 삭제`, async () => {
      if (!(await confirmDialog({ title: `"${g.name}" 분류를 삭제할까요?`, message: '분류만 지워요. 일정은 그대로 남아요.', confirmText: '삭제', danger: true }))) return;
      removeGroup(g.id); renderAll(); renderColors(); toast(`"${g.name}" 분류를 삭제했어요. 일정은 그대로 있어요`);
    }, 'cr-del')));
  fill(box, rows,
    groupEdit && !groupEdit.id ? editor(groupEdit)
      : h('div', { class: 'set-row grp-add-row' }, h('button', { type: 'button', class: 'btn sm ghost grp-add', onclick: () => { groupEdit = { id: null, name: '', start: '', end: '' }; renderColors(); } }, '+ 분류 추가')));
}
/* ───── 위쪽 보기 고르기 (지금 · 분류 · 전체) ───── */
function scopeOptions() {
  const now = new Set(currentIds());
  return [
    { value: 'current', label: '지금', sub: scopeSub('current') },
    ...groupsSorted().map(g => ({ value: g.id, label: g.name, sub: periodText(g), now: now.has(g.id) })),
    { value: NONE, label: '미분류', sub: scopeSub(NONE), special: true },
    { value: 'all', label: '전체', sub: '모든 일정' },
  ];
}
function setScope(v) {
  scopeOpen = false;
  setPref('subject', null);
  setPref('semester', v);
  // 캘린더를 그 분류의 첫 달로 (지금이거나 기간이 없으면 이번 달)
  const g = groupById(v);
  const s = g && groupStart(g);
  const base = s || new Date();
  ui.calMonth = new Date(base.getFullYear(), base.getMonth(), 1);
  ui.selectedDay = s ? null : startOfDay(new Date());
  renderSemester(); renderView();
}
// 목록 모양 (상단 펼침)
function scopeItems(onPick) {
  const cur = scopeValue();
  return scopeOptions().map(o => {
    const b = h('button', {
      type: 'button', role: 'option', class: `scope-item${o.value === 'current' || o.value === 'all' || o.special ? ' special' : ''}`,
      'aria-selected': o.value === cur ? 'true' : 'false', onclick: () => onPick(o.value),
    }, h('span', { class: 'si-text' }, h('b', null, o.label), h('small', null, o.sub)), h('span', { class: 'flt-check' }));
    if (o.value === cur) b.querySelector('.flt-check').innerHTML = CHECK_SVG;
    return b;
  });
}
// 칩 모양 (폰 필터 안)
function scopeChips(onPick) {
  const cur = scopeValue();
  return h('div', { class: 'scope-chip-row' },
    h('div', { class: 'scope-chips', role: 'radiogroup', 'aria-label': '보기' },
      scopeOptions().map(o => h('button', {
        type: 'button', role: 'radio', class: 'scope-chip', 'aria-checked': o.value === cur ? 'true' : 'false', title: o.sub,
        onclick: () => onPick(o.value),
      }, o.label))),
    iconBtn(GEAR_SVG, '분류 관리', () => { fltOpen = false; renderRail(); openSettings('colors'); }, 'scope-gear'));
}
const GEAR_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 6h13M3.5 14h13"/><circle cx="7.5" cy="6" r="2" class="fill-sheet"/><circle cx="12.5" cy="14" r="2" class="fill-sheet"/></svg>';
let scopeOpen = false;

/* ───── 검색 ───── */
function openSearch() {
  document.body.classList.add('search-open');
  $('#search').focus();
}
function closeSearch() {
  document.body.classList.remove('search-open');
  if (ui.query) { ui.query = ''; $('#search').value = ''; renderView(); }
  $('#btnSearch').focus();
}

/* ───── 필터 적용 ───── */
function visibleTasks() {
  const q = ui.query.trim().toLowerCase();
  const { subject, hideDone, starredOnly, kind } = state.prefs;
  return scopedTasks().filter(t => {
    if (hideDone && t.done) return false;
    if (kind === 'exam' && !isExam(t)) return false;
    if (kind === 'assignment' && isExam(t)) return false;
    if (starredOnly && !t.starred) return false;
    if (subject != null && (t.subject || '') !== subject) return false;
    if (q && !`${t.title} ${t.subject || ''} ${t.memo || ''} ${t.location || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/* ───── 다음 마감 한 줄 ───── */
function renderNext() {
  const now = new Date();
  const byDue = (a, b) => new Date(a.due) - new Date(b.due);
  const scoped = scopedTasks();
  const assignments = scoped.filter(t => !isExam(t) && !isEvent(t) && !hiddenInList(t));   // 마감이 있는 것만 (기타 일정은 제외)
  const pending = assignments.filter(t => !t.done);
  const upcoming = pending.filter(t => new Date(t.due) >= now).sort(byDue);
  const over = pending.length - upcoming.length;
  const nextExam = scoped.filter(t => isExam(t) && !t.done && groupOf(t, now) !== 'done').sort(byDue)[0];

  const line = h('p', { class: 'next-line' });
  const next = upcoming[0];
  if (next) {
    add(line,
      '다음 마감은 ',
      h('button', { type: 'button', onclick: () => openPanel(next) }, next.title),
      `, ${fmtDuration(new Date(next.due) - now)} 남았어요.`,
    );
  } else if (assignments.length) {
    add(line, over ? '마감이 지난 과제만 남아 있어요.' : '남은 과제가 없어요.');
  } else if (state.tasks.length && !scoped.length) {
    add(line, `${scopeValue() === 'all' ? '' : `${scopeLabel()}에는 `}일정이 없어요.`);
  } else {
    add(line, '과제를 추가하면 가장 가까운 마감을 여기에 알려 드려요.');
  }

  const parts = [line];
  // 일주일 안의 시험만 한 줄로
  if (nextExam && new Date(nextExam.due) - now < 7 * 864e5) {
    const d = new Date(nextExam.due);
    parts.push(h('p', { class: 'next-exam' },
      h('span', { class: 'exam-word' }, '시험'),
      h('button', { type: 'button', onclick: () => openPanel(nextExam) },
        displayTitle(nextExam)),
      ` ${fmtDate(d, false)} ${timeRange(nextExam)}`,
      ` · ${dday(nextExam, now).label}`));
  }
  // 토큰이 만료되면 자동 가져오기가 멈추므로 눈에 띄게
  if (state.lms.error === 'token_invalid') {
    parts.push(h('p', { class: 'next-alert' }, '스마트캠퍼스 연결이 끊겨서 과제를 못 가져오고 있어요. ',
      h('button', { type: 'button', onclick: () => openSettings('lms') }, '다시 연결')));
  }
  fill($('#next'), parts);
}

/* ───── 왼쪽 필터 ───── */
function subjectsWithCounts() {
  const map = new Map();
  const now = new Date();
  for (const t of scopedTasks()) {
    if (hiddenInList(t)) continue;   // 목록에 안 보이는 종류(휴강 · 알바 등)는 개수에서도 뺌
    const k = t.subject || '';
    const v = map.get(k) || { total: 0, pending: 0 };
    v.total++; if (groupOf(t, now) !== 'done') v.pending++;   // 끝난 시험은 남은 일로 세지 않음
    map.set(k, v);
  }
  const sorted = [...map.entries()].sort((a, b) => (b[1].pending - a[1].pending) || a[0].localeCompare(b[0], 'ko'));
  // 설정에서 정한 과목 순서가 있으면 그 순서로 ('과목 없음'은 맨 뒤)
  const order = orderSubjects(sorted.map(([n]) => n).filter(Boolean));
  const byName = new Map(sorted);
  return [...order.map(n => [n, byName.get(n)]), ...(byName.has('') ? [['', byName.get('')]] : [])];
}

function renderRail() {
  const rail = $('#rail');
  const cur = state.prefs.subject;
  const subjects = subjectsWithCounts();
  const now = new Date();
  const pendingAll = scopedTasks().filter(t => !hiddenInList(t) && groupOf(t, now) !== 'done').length;

  const item = (label, value, count, color) => h('li', null,
    h('button', {
      type: 'button', 'aria-pressed': cur === value ? 'true' : 'false',
      onclick: () => setPref('subject', cur === value && value !== null ? null : value),
    },
    h('i', { class: 'tab', style: { background: color || 'transparent' } }),
    h('span', { class: 'name' }, label),
    h('span', { class: 'count' }, count)));

  const list = h('ul', { class: 'subject-list' },
    item('전체', null, pendingAll, 'var(--ink)'),
    subjects.map(([name, c]) => item(name || '과목 없음', name, c.pending, subjectColor(name))));

  const toggle = (key, label) => h('label', { class: 'check-row' },
    h('input', { type: 'checkbox', checked: !!state.prefs[key], onchange: e => setPref(key, e.target.checked) }),
    h('span', null, label));

  // 좁은 화면: 칩 대신 필터 버튼 하나 → 펼치면 과목 고르기 + 보기 옵션
  // 필터 자리: 폰은 목록 · 캘린더 옆 아이콘, 중간 너비는 같은 자리에 분류 + 필터를 합친 버튼, 넓은 화면은 왼쪽 목록
  const phone = matchMedia('(max-width: 640px)').matches;
  const mid = !phone && matchMedia('(max-width: 960px)').matches;
  const top = phone || mid;
  const flt = buildFilter(subjects, pendingAll, { icon: phone, scope: mid });
  $('#fltSlot')?.replaceChildren(...(top ? [flt] : []));
  rail.replaceChildren(
    top ? '' : flt,
    h('div', null, list),
    h('div', { class: 'toggles' },
      h('label', { class: 'check-row' },
        h('input', { type: 'checkbox', checked: state.prefs.kind === 'exam', onchange: e => setPref('kind', e.target.checked ? 'exam' : null) }),
        h('span', null, '시험만')),
      toggle('starredOnly', '중요한 것만'),
      toggle('hideDone', '완료 숨기기')),
  );

}

/* ───── 좁은 화면 필터 ───── */
let fltOpen = false;
const CHECK_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 10.5l3 3 6-7"/></svg>';
function buildFilter(subjects, pendingAll, { icon = false, scope = false } = {}) {
  const cur = state.prefs.subject;
  const opts = [
    state.prefs.kind === 'exam' ? '시험만' : null,
    state.prefs.starredOnly ? '중요만' : null,
    state.prefs.hideDone ? '완료 숨김' : null,
  ].filter(Boolean);
  // 폰에서는 보기(지금 · 분류 · 전체) 고르기도 이 필터 안에 (상단바가 좁아서)
  const otherSem = scopeValue() !== 'current';
  const semText = otherSem ? scopeLabel() : null;
  // 분류를 골랐으면 그 이름만 (과목까지 골랐으면 "분류 · 과목"), 안 골랐으면 전체 과목
  const label = cur === null ? (semText || '전체 과목') : [semText, cur || '과목 없음'].filter(Boolean).join(' · ');
  const active = cur !== null || opts.length || otherSem;
  // 폰 상단: 글자 없이 아이콘만 (필터를 쓰는 중이면 파란 점)
  const btn = h('button', {
    type: 'button', class: `flt-btn${active ? ' on' : ''}${icon ? ' icon-only' : ''}${scope ? ' with-scope' : ''}`, 'aria-expanded': fltOpen ? 'true' : 'false',
    'aria-haspopup': 'dialog', style: { '--c': cur === null ? 'var(--ink)' : subjectColor(cur) },
    title: icon || scope ? `필터: ${[label, ...opts].join(' · ')}` : null, 'aria-label': icon || scope ? `필터: ${[label, ...opts].join(' · ')}` : null,
    onclick: () => { fltOpen = !fltOpen; renderRail(); },
  },
  h('svg-slot'),
  // 중간 너비: 분류(지금 · 2026년 2학기)를 보이고, 과목 · 보기 필터를 쓰는 중이면 점
  scope ? [h('b', { class: 'flt-scope' }, scopeLabel()), h('span', { class: 'flt-scope-sub' }, scopeSub()),
    cur !== null || opts.length ? h('i', { class: 'flt-on-dot' }) : null] :
  icon ? (active ? h('i', { class: 'flt-on-dot' }) : null) : [
    cur === null ? null : h('i', { class: 'flt-dot' }), h('span', { class: 'flt-label' }, label),
    opts.length ? h('span', { class: 'flt-opts' }, opts.join(' · ')) : null]);
  btn.querySelector('svg-slot').outerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 5.5h13M6 10h8M8.5 14.5h3"/></svg>';
  const clear = cur !== null || opts.length ? h('button', {
    type: 'button', class: 'btn icon ghost flt-clear', title: '필터 지우기', 'aria-label': '필터 지우기',
    onclick: () => { fltOpen = false; state.prefs.kind = null; state.prefs.starredOnly = false; state.prefs.hideDone = false; setPref('subject', null); },
  }) : null;
  if (clear) clear.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg>';

  const subjRow = (name, value, count, color) => {
    const on = cur === value;
    const li = h('li', null, h('button', {
      type: 'button', class: 'flt-item', role: 'radio', 'aria-checked': on ? 'true' : 'false', style: { '--c': color },
      onclick: () => { fltOpen = false; setPref('subject', value); },
    }, h('i', { class: color ? 'flt-dot' : 'flt-dot none' }), h('span', { class: 'flt-name' }, name), h('span', { class: 'flt-count' }, count), h('span', { class: 'flt-check' })));
    if (on) li.querySelector('.flt-check').innerHTML = CHECK_SVG;
    return li;
  };
  const toggle = (label, on, onchange) => h('label', { class: 'flt-toggle' },
    h('span', null, label), h('input', { type: 'checkbox', role: 'switch', checked: on, onchange: e => onchange(e.target.checked) }));
  const pop = fltOpen ? h('div', { class: `flt-pop${icon ? ' right' : ''}`, role: 'dialog', 'aria-label': '필터' },
    h('div', { class: 'flt-sem' }, scopeChips(v => { fltOpen = false; setScope(v); })),
    h('ul', { class: 'flt-list', role: 'radiogroup', 'aria-label': '과목' },
      subjRow('전체 과목', null, pendingAll, null),
      subjects.map(([name, c]) => subjRow(name || '과목 없음', name, c.pending, subjectColor(name)))),
    h('div', { class: 'flt-toggles' },
      toggle('시험만', state.prefs.kind === 'exam', v => setPref('kind', v ? 'exam' : null)),
      toggle('중요한 것만', !!state.prefs.starredOnly, v => setPref('starredOnly', v)),
      toggle('완료 숨기기', !!state.prefs.hideDone, v => setPref('hideDone', v))),
    (icon || scope) && clear ? h('button', { type: 'button', class: 'flt-reset', onclick: () => clear.click() }, '필터 지우기') : null) : null;
  return h('div', { class: 'flt-bar' }, h('div', { class: 'flt-row' }, btn, icon || scope ? null : clear), pop);
}
document.addEventListener('pointerdown', e => {
  if (fltOpen && !e.target.closest('.flt-bar, #topTitle')) { fltOpen = false; renderRail(); }
}, true);
// 폰 ↔ 넓은 화면으로 바뀌면 필터 자리를 옮김
for (const q of ['(max-width: 640px)', '(max-width: 960px)']) matchMedia(q).addEventListener('change', () => { fltOpen = false; renderRail(); });
document.addEventListener('keydown', e => {
  if (fltOpen && e.key === 'Escape') { fltOpen = false; renderRail(); $('.flt-btn')?.focus(); }
});

/* ───── 본문 ───── */
const ctx = () => ({
  now: new Date(),
  total: scopedTasks().length,
  showDone: ui.showDone,
  calMonth: ui.calMonth,
  selectedDay: ui.selectedDay,
  onToggle: id => {
    const t = state.tasks.find(x => x.id === id);
    toggleDone(id);
    if (t && t.done) toast(`"${t.title}" ${isExam(t) ? '응시 완료로 표시했어요' : '완료했어요'}`, '되돌리기', () => toggleDone(id));
  },
  onStar: id => toggleStar(id),
  onOpen: t => openPanel(t),
  onNew: (d, kind) => openPanel(null, d, kind || 'assignment'),
  onToggleDoneGroup: () => { ui.showDone = !ui.showDone; renderView(); },
  onMonth: dir => {
    if (dir === 0) { const n = new Date(); ui.calMonth = new Date(n.getFullYear(), n.getMonth(), 1); ui.selectedDay = startOfDay(n); }
    else ui.calMonth = new Date(ui.calMonth.getFullYear(), ui.calMonth.getMonth() + dir, 1);
    renderView();
  },
  onSelectDay: d => {
    ui.selectedDay = d;
    if (d.getMonth() !== ui.calMonth.getMonth()) ui.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    renderView();
  },
  onShowSubject: name => { setPref('subject', name); setView('list'); },
});

let studyShown = false;
const isStudying = () => state.prefs.mode === 'study' && !isCompact;
const studyTab = () => (state.prefs.studyView === 'records' ? 'records' : 'today');
// 지금 화면에 맞는 주소 해시: #list #calendar #study #records
// 설정은 '#settings'를 쓰지 않는다: 그건 "학교 연동 다시 연결" 알림이 여는 주소라서, 새로고침하면 학교 연동으로 갔다
const curHash = () => (ui.screen === 'settings' ? (ui.settingsPage ? `set=${ui.settingsPage}` : 'set') : ui.screen) || (isStudying() ? (studyTab() === 'records' ? 'records' : 'study') : state.prefs.view);

let friendsShown = false;
function renderView() {
  const view = state.prefs.view;
  // 친구 · 설정은 일정 · 공부와 따로 한 화면
  const screen = ui.screen;
  const wide = wideMq.matches;
  // 값이 빈 data-screen도 CSS의 body[data-screen]에 걸리므로, 화면이 아닐 때는 속성 자체를 지움
  if (screen && !wide) document.body.dataset.screen = screen; else delete document.body.dataset.screen;
  if (screen && wide) document.body.dataset.panel = screen; else delete document.body.dataset.panel;
  $('#viewFriends').hidden = screen !== 'friends';
  $('#settings').hidden = screen !== 'settings';
  placeScreenBar(screen && wide ? screen : null);
  $('#scrim').hidden = !(screen && wide) && $('#panel').hidden;
  const here = screen || (isStudying() ? 'study' : state.prefs.view);
  $$('#tabbar button').forEach(b => b.setAttribute('aria-current', b.dataset.go === here ? 'page' : 'false'));
  if (screen) {
    if (!wide) {
      document.body.classList.remove('study-mode', 'search-open');
      $$('#modeBtn .ms-opt').forEach(o => { o.classList.remove('on'); o.setAttribute('aria-selected', 'false'); });
      $('#timerChip').hidden = true;
    }
    renderScreenBar();
    if (screen === 'friends') { if (!friendsShown) { friendsShown = true; onShowFriends(); } else renderFriendsScreen(); }
    else friendsShown = false;
    if (!wide) return;               // 웹은 아래 일정 · 공부 화면도 그대로 그린다
  } else friendsShown = false;
  // 왼쪽 위 버튼: 일정 ↔ 공부. 탭도 모드에 따라 목록·캘린더 / 오늘·기록
  const studying = isStudying();
  document.body.classList.toggle('study-mode', studying);
  if (studying) document.body.classList.remove('search-open');
  $('#modeLabel').textContent = studying ? '공부' : '일정';
  $('#modeBtn').dataset.mode = studying ? 'study' : 'plan';
  $$('#modeBtn .ms-opt').forEach(o => {
    const on = o.dataset.m === (studying ? 'study' : 'plan');
    o.classList.toggle('on', on);
    o.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('#planViews').hidden = studying;
  $('#studyViews').hidden = !studying;
  $('#btnFriends').hidden = !studying;               // 친구 버튼은 공부 탭에만
  $$('#planViews button').forEach(b => b.setAttribute('aria-selected', b.dataset.view === view ? 'true' : 'false'));
  $$('#studyViews button').forEach(b => b.setAttribute('aria-selected', b.dataset.view === studyTab() ? 'true' : 'false'));
  $('#viewStudy').hidden = !studying;
  renderTimerChip();
  if (studying) {
    if (!studyShown) { studyShown = true; onShowStudy(); } else renderStudy();
    return;
  }
  studyShown = false;
  const root = $('#view');
  const tasks = visibleTasks();
  // 목록에 안 보이게 한 기타 종류(휴강 등)는 캘린더에만 (검색할 때는 보임)
  const listed = ui.query.trim() ? tasks : tasks.filter(t => !hiddenInList(t));
  if (isCompact) renderCompact(root, listed);
  else if (view === 'calendar') renderCalendar(root, tasks, ctx());
  else renderList(root, listed, ctx());
}

/* ───── 노션 임베드용 간단 모드 (?compact) ───── */
// 다가오는 일정 몇 개만 크게. 나머지는 "전체 보기"로 새 창에서.
const isCompact = new URLSearchParams(location.search).has('compact');
if (isCompact) document.body.classList.add('compact');
const COMPACT_LIMIT = 6;
function renderCompact(root, tasks) {
  const now = new Date();
  const open = tasks.filter(t => groupOf(t, now) !== 'done').sort((a, b) => new Date(a.due) - new Date(b.due));
  const full = `${location.origin}${location.pathname}#list`;
  fill(root,
    open.length
      ? h('ul', { class: 'rows compact-rows' }, open.slice(0, COMPACT_LIMIT).map(t => taskRow(t, ctx())))
      : h('p', { class: 'compact-empty' }, '남은 일정이 없어요.'),
    h('p', { class: 'compact-more' },
      open.length > COMPACT_LIMIT ? `외 ${open.length - COMPACT_LIMIT}개 · ` : '',
      h('a', { href: full, target: '_blank', rel: 'noopener' }, '전체 보기')));
}

// 일정 화면에서 타이머가 돌고 있으면 상단에 작게
function renderTimerChip() {
  const chip = $('#timerChip');
  const t = timerSummary();
  const show = !!t && !isStudying() && !isCompact;
  chip.hidden = !show;
  if (!show) return;
  chip.className = `timer-chip${t.rest ? ' rest' : ''}${t.paused ? ' paused' : ''}`;
  // 일정 화면에서는 시간만 (무슨 공부인지는 공부 화면에서)
  chip.replaceChildren(h('i'), h('span', { class: 'tc-time' }, t.text));
  chip.title = t.rest ? '쉬는 시간 · 공부 화면으로' : t.paused ? '멈춤 · 공부 화면으로' : '공부 중 · 공부 화면으로';
}
function onTimer() {
  renderTimerChip();
  const t = timerSummary();
  const fabTime = $('#fabTime');
  if (fabTime && t) fabTime.textContent = t.text;
  document.title = t && !t.paused ? `${t.text} ${t.rest ? '휴식' : '집중'} · S-DAY` : 'S-DAY';
}

// v: list | calendar (일정) · study | today | records (공부)
function setView(v) {
  if (v === 'settings') { openSettings(); return; }
  if (/^set(=\w+)?$/.test(v)) { openSettings(v.split('=')[1]); return; }
  if (v === 'friends') { ui.screen = 'friends'; history.replaceState(null, '', '#friends'); renderView(); window.scrollTo(0, 0); return; }
  ui.screen = null;
  const p = state.prefs;
  if (v === 'study' || v === 'today') { p.mode = 'study'; p.studyView = 'today'; }
  else if (v === 'records') { p.mode = 'study'; p.studyView = 'records'; }
  else { p.mode = 'plan'; p.view = ['list', 'calendar'].includes(v) ? v : 'list'; }
  setPref('studyView', p.studyView || 'today');      // 저장하고 다시 그리기
  const hash = `#${curHash()}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
}
function toggleMode() {
  setView(state.prefs.mode === 'study' ? state.prefs.view : studyTab());
}

/* ───── 폰: 옆으로 밀어서 탭 넘기기 (목록 ⇔ 캘린더 ⇔ 공부 오늘 ⇔ 기록) ───── */
// 옆으로 밀기는 아래 탭바 순서대로: 일정 ⇔ 캘린더 ⇔ 공부 ⇔ 친구 ⇔ 설정 (항목 안 상세 화면에서는 안 됨)
const SWIPE_ORDER = ['list', 'calendar', 'study', 'friends', 'settings'];
function swipeHere() {
  if (ui.screen === 'settings') return ui.settingsPage ? null : 'settings';
  if (ui.screen === 'friends') return friendsTab() === 'rank' ? 'friends' : null;
  return isStudying() ? 'study' : state.prefs.view;
}
function initSwipe() {
  let s = null;
  // 가로로 움직이는 것(입력 칸, 타임라인, 가로 스크롤, 창, 펼친 목록) 위에서 시작한 건 넘기기로 치지 않음
  const SKIP = 'input, textarea, select, [contenteditable], .tl-wrap, .editable, .yg-scroll, .segmented, .sp-pop, .amb-pop, .scope-pop, .flt-pop, dialog, .panel, .picker, [data-noswipe]';
  document.addEventListener('touchstart', e => {
    s = null;
    if (e.touches.length !== 1 || !matchMedia('(max-width: 900px)').matches) return;
    if (document.querySelector('dialog[open], .sheet-root, .menu-root') || !$('#panel').hidden || document.body.classList.contains('search-open')) return;
    if (e.target.closest(SKIP)) return;
    const t = e.touches[0];
    s = { x: t.clientX, y: t.clientY, at: Date.now() };
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!s) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x, dy = t.clientY - s.y, dt = Date.now() - s.at;
    s = null;
    if (dt > 700 || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
    const i = SWIPE_ORDER.indexOf(swipeHere());
    const j = i + (dx < 0 ? 1 : -1);
    if (i < 0 || j < 0 || j >= SWIPE_ORDER.length) return;
    const main = $('.app');
    main.classList.remove('swipe-left', 'swipe-right'); void main.offsetWidth;
    main.classList.add(dx < 0 ? 'swipe-left' : 'swipe-right');
    const go = SWIPE_ORDER[j];
    setView(go === 'study' ? studyTab() : go);
  }, { passive: true });
}

/* ───── 상태 표시 ───── */
let notice = null, noticeTimer = null;
function renderStatus() {
  const el = $('#status');
  el.className = 'status';
  if (state.inflight > 0) { el.classList.add('busy'); el.textContent = '저장하고 불러오는 중…'; }
  else if (state.syncError) { el.classList.add('err'); el.textContent = `${state.syncError} · 눌러서 다시 시도`; }
  else if (notice) { el.classList.add('ok'); el.textContent = notice; }
  else if (state.lastSync) { el.classList.add('ok'); el.textContent = `저장됨 · ${fmtClock(state.lastSync)}`; }
  else el.textContent = '불러오는 중…';
}

let tokenEditing = false, kcuEditing = false;
function renderLms() {
  const l = state.lms;
  const feed = l.feed ?? (l.connected && !l.token), token = !!l.token;
  $('#btnLmsNow').hidden = !l.connected && !l.kcu;
  $('#btnFeedClear').hidden = !feed;
  $('#btnFeedSave').textContent = feed ? '바꾸기' : '연동';
  $('#btnTokenClear').hidden = !token;
  // 토큰 칸은 한 줄: [연결] / [바꾸기]를 누르면 입력 칸이 아래에 펼쳐짐
  $('#btnTokenChange').textContent = tokenEditing ? '닫기' : token ? '다시 연결' : '연결';
  $('#tokenForm').hidden = !tokenEditing;
  $('#btnTokenSave').textContent = token ? '바꾸기' : '연결';
  // 학번 로그인은 숭실대만 (다른 학교는 직접 토큰 넣기)
  const ssu = lmsOrigin() === 'https://canvas.ssu.ac.kr';
  $('#lmsLoginForm').hidden = !ssu; $('#lmsLoginNote').hidden = !ssu; $('#lmsSchool').hidden = !ssu;
  if (!ssu) $('#tokenHelp').open = true;
  $('#tokenSub').textContent = token ? `…${l.tokenHint} 연결됨` : '하루 3번 자동으로 가져와요';
  $('#bookmarkletSection').hidden = token;          // 토큰이 있으면 북마클릿은 필요 없음
  // 학교 LMS 주소 (기본 숭실대)
  const origin = lmsOrigin();
  const host = origin.replace(/^https:\/\//, '');
  if (document.activeElement !== $('#originInput')) $('#originInput').value = host;
  $('#originSum').textContent = host;
  $('#originSub').textContent = host === 'canvas.ssu.ac.kr' ? 'Canvas를 쓰는 학교라면 그 학교 주소로 바꿔요' : `${host} 에서 가져와요`;
  $('#tokenSettingsLink').href = `${origin}/profile/settings`;
  $('#plannerUrl').textContent = $('#plannerUrl').textContent.replace(/^https:\/\/[^/]+/, origin);
  $('#lmsNavDot').hidden = !l.error && !l.kcuError;
  paintMe();
  // 숭실사이버대
  $('#btnKcuOpen').textContent = kcuEditing ? '닫기' : l.kcu ? '다시 연결' : '연결';
  $('#btnKcuClear').hidden = !l.kcu;
  $('#kcuForm').hidden = !kcuEditing;
  const ks = $('#kcuSub');
  ks.className = 'set-sub';
  if (!l.kcu) ks.textContent = '하루 3번 자동으로 가져와요';
  else if (l.kcuError) { ks.classList.add('err'); ks.textContent = errText(new Error(l.kcuError)); }
  else { ks.classList.add('ok'); ks.textContent = `…${l.kcuHint} 연결됨 · ${l.kcuSyncedAt ? `${fmtAgo(new Date(l.kcuSyncedAt))} 가져옴` : '아직 가져오기 전'}`; }
  const st = $('#lmsState');
  st.className = 'set-sub';
  if (!l.connected) st.textContent = l.kcu ? '스마트캠퍼스 연결 안 됨 · 사이버대만 연결' : '연결 안 됨';
  else if (l.error) { st.classList.add('err'); st.textContent = errText(new Error(l.error)); }
  else {
    st.classList.add('ok');
    const how = token ? '토큰' : '캘린더 피드';
    st.textContent = l.syncedAt ? `${how} · ${fmtAgo(new Date(l.syncedAt))} 가져옴` : `${how} · 아직 가져오기 전`;
  }
}

const lmsOrigin = () => state.lms?.origin || 'https://canvas.ssu.ac.kr';

async function saveOrigin() {
  const m = $('#originMsg');
  const v = $('#originInput').value.trim();
  m.className = 'msg';
  try {
    const before = lmsOrigin();
    await setOrigin(v);
    $('#originInput').blur();
    m.classList.add('ok');
    m.textContent = lmsOrigin() === before ? '그대로예요' : `${lmsOrigin().replace(/^https:\/\//, '')} 로 바꿨어요${state.lms.token ? '. 토큰도 그 학교 것으로 바꿔 주세요' : ''}`;
    renderLms();
  } catch (e) { m.classList.add('err'); m.textContent = errText(e); }
}

function fmtAgo(d) {
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  if (min < 60 * 24) return `${Math.floor(min / 60)}시간 전`;
  return fmtDate(d, false);
}

/* ───── 스마트캠퍼스 공지 ───── */
const notices = { list: [] };
async function loadNotices() {
  if (!state.code || !state.lms.token) { notices.list = []; renderNoticeBtn(); return; }
  try { notices.list = (await api.notices(state.code)) || []; } catch { /* 다음에 다시 */ }
  renderNoticeBtn();
}
function renderNoticeBtn() {
  const unread = notices.list.filter(n => !n.read).length;
  $('#btnNotices').hidden = !state.lms.token && !notices.list.length;
  $('#noticeDot').hidden = !unread;
  $('#btnNotices').title = unread ? `새 공지 ${unread}개` : '스마트캠퍼스 공지';
}
function fillNotices() {
  const list = $('#noticeList');
  fill(list, notices.list.length ? notices.list.map(n => h('li', { class: n.read ? 'notice' : 'notice unread', style: { '--c': subjectColor(n.subject) } },
    h('div', { class: 'notice-meta' }, n.subject ? h('span', null, n.subject) : null, h('span', null, fmtAgo(new Date(n.postedAt)))),
    n.url ? h('a', { class: 'notice-title', href: n.url, target: '_blank', rel: 'noopener noreferrer' }, n.title) : h('b', { class: 'notice-title' }, n.title),
    n.preview ? h('p', { class: 'notice-preview' }, n.preview) : null,
  )) : h('li', { class: 'notice-empty' }, '최근 30일 공지가 없어요.'));
}
async function openNotices() {
  fillNotices();
  $('#noticesDialog').showModal();
  // 열 때마다 새로 불러옴 (서버에서 방금 가져온 공지까지)
  const before = notices.list.map(n => n.id).join();
  await loadNotices();
  if ($('#noticesDialog').open && notices.list.map(n => n.id).join() !== before) fillNotices();
  if (notices.list.some(n => !n.read)) {
    api.noticesRead(state.code).catch(() => {});
    notices.list = notices.list.map(n => ({ ...n, read: true }));
    renderNoticeBtn();
  }
}

/* ───── 내 캘린더로 보내기 ───── */
// 주소 "새로 만들기": 이미 있으면 먼저 물어봄 (이전 주소가 막히므로)
const confirmNewKey = (exists, what) => !exists || confirmDialog({
  title: `${what}을 새로 만들까요?`,
  message: '이전 주소는 더 이상 쓸 수 없어요. 이미 붙여 둔 곳은 새 주소로 바꿔야 해요.',
  confirmText: '새로 만들기', danger: true,
});
let calExists = false;
async function loadCalendar() {
  $('#calBox').hidden = true; $('#calMsg').textContent = '';
  try { calExists = !!(await api.calendarStatus(state.code)); } catch { calExists = false; }
  $('#calSub').textContent = calExists ? '만든 주소가 있어요' : '구글 · 아이폰 캘린더에 보내요';
  $('#btnCalKey').textContent = calExists ? '새로 만들기' : '주소 만들기';
}
async function makeCalendarKey() {
  const btn = $('#btnCalKey'), msg = $('#calMsg');
  if (!(await confirmNewKey(calExists, '구독 주소'))) return;
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '';
  try {
    const key = await api.calendarKey(state.code);
    const url = `${CALENDAR_FEED_URL}?k=${key}`;
    const webcal = url.replace(/^https:/, 'webcal:');
    $('#calUrl').value = url;
    $('#calGoogle').href = `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`;
    $('#calApple').href = webcal;
    $('#calBox').hidden = false;
    calExists = true;
    btn.textContent = '새로 만들기';
    $('#calSub').textContent = '구독하면 몇 시간마다 저절로 새로 고쳐져요';
  } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  finally { btn.disabled = false; }
}

/* ───── 받은 피드백 (관리자 보드에서만 보임) ───── */
let fbAdmin = false;
const FB_ADMIN_LOCAL = 'ddayboard.feedbackAdmin';
async function loadFeedbackAdmin() {
  if (!state.code) return;
  let r;
  try { r = await api.feedbackList(state.code); }
  catch { fbAdmin = false; storage.del(FB_ADMIN_LOCAL); paintFeedbackDots(0); $('#feedbackAdmin').hidden = true; return; }
  fbAdmin = true; storage.set(FB_ADMIN_LOCAL, '1');
  paintFeedbackDots(r.unread);
  $('#feedbackAdmin').hidden = !(settingsOpen() && ui.settingsPage === 'feedback');
  $('#fbCount').textContent = r.unread ? `${r.unread}개 새 글` : '';
  const list = $('#fbList');
  list.replaceChildren(...(r.items.length ? r.items.map(f => h('div', { class: `set-row stack fb-item${f.unread ? ' new' : ''}` },
    h('div', { class: 'fb-head' }, h('b', null, f.unread ? '새 글' : '의견'), h('span', { class: 'set-sub' }, fmtAgo(new Date(f.at)))),
    h('p', { class: 'fb-msg' }, f.message),
    f.contact ? h('span', { class: 'set-sub' }, `연락처 ${f.contact}`) : null))
    : [h('div', { class: 'set-row' }, h('span', { class: 'set-sub' }, '아직 받은 피드백이 없어요'))]));
  // 목록을 열어 본 것으로 치고 읽음 처리 (설정의 이 기기 탭이 열려 있을 때만)
  if (r.unread && settingsOpen() && ui.settingsPage === 'feedback') api.feedbackRead(state.code).then(() => paintFeedbackDots(0)).catch(() => {});
}
function paintFeedbackDots(n) {
  $('#devNavDot').hidden = !n;
  $('#btnSettings').classList.toggle('has-dot', !!n);
  $('#tabSettings').classList.toggle('has-dot', !!n);
}

/* ───── 폰 위젯 ───── */
// 위젯 주소는 열쇠 원본을 저장하지 않아서(해시만) 만든 직후에만 보여 준다. 이 기기에는 복사용으로 기억
let widgetExists = false, embedKey = null, embedView = '';
function paintEmbed() {
  const ok = !!embedKey;
  $('#embedUrl').hidden = !ok; $('#embedViewRow').hidden = !ok; $('#btnEmbedCopy').disabled = !ok;
  $('#embedSub').hidden = ok;
  $('#embedUrl').value = ok ? new URL(`embed?key=${encodeURIComponent(embedKey)}${embedView ? `&view=${embedView}` : ''}`, location.href).href : '';
  $$('#embedView button').forEach(b => b.setAttribute('aria-checked', b.dataset.view === embedView ? 'true' : 'false'));
}
const WIDGET_LOCAL = 'ddayboard.widgetUrl';
async function loadWidget() {
  $('#widgetMsg').textContent = '';
  try { widgetExists = !!(await api.widgetStatus(state.code)); } catch { widgetExists = false; }
  const saved = widgetExists ? storage.get(WIDGET_LOCAL) : null;
  $('#widgetBox').hidden = !saved;
  if (saved) $('#widgetUrl').value = saved;
  for (const b of $('#iosCopy').querySelectorAll('button')) b.disabled = !saved;
  // 노션 임베드 주소: 위젯 열쇠를 그대로 쓰는 읽기 전용 화면 (보여 줄 것은 칩으로 고름)
  embedKey = saved ? new URL(saved).searchParams.get('k') : null;
  paintEmbed();
  $('#widgetSub').hidden = !!saved;
  $('#widgetSub').textContent = widgetExists ? '이 기기에는 주소가 없어요' : '폰 홈 화면에 넣어요';
  $('#btnWidgetKey').textContent = widgetExists ? '새로 만들기' : '주소 만들기';
  // 노션 타이머 주소: 켜고 끌 수 있는 별도 열쇠 (위젯 열쇠와 따로)
  try { timerExists = !!(await api.timerKeyStatus(state.code)); } catch { timerExists = false; }
  const tsaved = timerExists ? storage.get(TIMER_LOCAL) : null;
  $('#timerBox').hidden = !tsaved;
  if (tsaved) $('#timerUrl').value = tsaved;
  $('#timerSub').hidden = !!tsaved;
  $('#timerSub').textContent = timerExists ? '이 기기에는 주소가 없어요' : '노션에서 타이머를 켜고 꺼요';
  $('#btnTimerKey').textContent = timerExists ? '새로 만들기' : '주소 만들기';
}
let timerExists = false;
const TIMER_LOCAL = 'ddayboard.timerEmbedUrl';
async function makeTimerKey() {
  const btn = $('#btnTimerKey'), msg = $('#widgetMsg');
  if (!(await confirmNewKey(timerExists, '타이머 주소'))) return;
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '';
  try {
    const key = await api.timerKey(state.code);
    storage.set(TIMER_LOCAL, new URL(`embed?view=timer&key=${encodeURIComponent(key)}`, location.href).href);
    await loadWidget();
    msg.className = 'msg ok'; msg.textContent = '타이머 주소를 만들었어요';
  } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  finally { btn.disabled = false; }
}
async function makeWidgetKey() {
  const btn = $('#btnWidgetKey'), msg = $('#widgetMsg');
  if (!(await confirmNewKey(widgetExists, '위젯 주소'))) return;
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '';
  try {
    const url = `${WIDGET_URL}?k=${await api.widgetKey(state.code)}`;
    storage.set(WIDGET_LOCAL, url);
    widgetExists = true;
    await loadWidget();
    msg.className = 'msg ok'; msg.textContent = '주소를 만들었어요';
  } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  finally { btn.disabled = false; }
}
// 아이폰 Scriptable 스크립트: 주소를 넣은 채로 복사
async function copyIosScript(kind, name) {
  const msg = $('#widgetMsg');
  try {
    const src = await (await fetch('widgets/ios/S-DAY.js', { cache: 'no-store' })).text();
    const code = src.replace("'__WIDGET_URL__'", JSON.stringify($('#widgetUrl').value).replace(/"/g, "'"))
      .replace("'__KIND__'", `'${kind}'`)
      .replace("'__OPACITY__'", `'${$('#iosOpacity').value}'`)
      .replace("'__THEME__'", `'${$('#iosTheme').value}'`);
    let ok = false;
    try { await navigator.clipboard.writeText(code); ok = true; } catch { /* 노션 안에서는 막힐 수 있음 */ }
    if (!ok) {
      const ta = h('textarea', { style: { position: 'fixed', opacity: '0', top: '0' } }, code);
      $('#settings').append(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    msg.className = ok ? 'msg ok' : 'msg err';
    msg.textContent = ok ? `스크립트를 복사했어요. Scriptable에 붙여 넣고 제목을 "${name}"로 해 주세요` : '복사가 막혀 있어요. S-DAY를 새 창으로 열어 다시 해 주세요';
  } catch (e) { msg.className = 'msg err'; msg.textContent = '복사하지 못했어요. 다시 해 주세요'; }
}

/* ───── 마감 알림 ───── */
const push = { subscribed: false, leads: DEFAULT_LEADS.slice(), busy: false };

function renderPush() {
  const support = pushSupport();
  const st = $('#pushState');
  const on = support === 'ok' && push.subscribed;
  st.className = 'set-sub';
  $('#pushOpen').hidden = support !== 'embedded';
  const sw = $('#pushSwitch');
  sw.setAttribute('aria-checked', on ? 'true' : 'false');
  sw.disabled = push.busy || support !== 'ok';
  $('#btnPushTest').hidden = !on;
  $('#btnPushTest').disabled = push.busy;
  if (support === 'embedded') st.textContent = '노션 안에서는 켤 수 없어요';
  else if (support === 'ios-install') st.textContent = '아이폰은 홈 화면에 추가한 앱에서 켤 수 있어요';
  else if (support === 'unsupported') st.textContent = '이 브라우저는 알림을 지원하지 않아요';
  else if (support === 'denied') { st.classList.add('err'); st.textContent = '브라우저에서 이 사이트 알림이 차단돼 있어요'; }
  else if (on) { st.classList.add('ok'); st.textContent = `켜짐 · ${leadText(push.leads)}`; }
  else st.textContent = '꺼짐';
  $('#pushLeadsRow').hidden = support !== 'ok';
  $('#pushLeadsRow').disabled = push.busy;
  $('#pushTestRow').hidden = !on;
  $('#pushLeadsValue').textContent = leadText(push.leads);
  paintMe();
}

function leadText(leads) {
  const names = LEAD_OPTIONS.filter(([m]) => leads.includes(m)).map(([, l]) => l.replace(' 전', ''));
  return names.length ? `${names.join(', ')} 전` : '고르기';
}

async function pushTask(label, fn, okText) {
  const msg = $('#pushMsg');
  push.busy = true; msg.className = 'msg'; msg.textContent = label; renderPush();
  try { await fn(); msg.className = 'msg ok'; msg.textContent = okText || ''; }
  catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  finally { push.busy = false; renderPush(); }
}

async function loadPush() {
  if (!state.code || pushSupport() !== 'ok') { renderPush(); return; }
  try {
    const st = await pushStatus(state.code);
    push.subscribed = !!st.subscribed;
    if (st.subscribed && Array.isArray(st.leads)) push.leads = st.leads;
  } catch { /* 다음에 다시 */ }
  renderPush();
}

// 알림 시점을 바꿈. 하나도 없으면 거절(false)
function setLeadsTo(list) {
  const next = list.slice().sort((a, b) => b - a);
  if (!next.length) { toast('알림 시점을 하나 이상 골라 주세요'); return false; }
  push.leads = next;
  renderPush();
  if (!push.subscribed) return true;
  pushTask('저장하는 중…', async () => {
    const r = await setLeads(state.code, push.leads);
    if (r && Array.isArray(r.leads)) push.leads = r.leads;
  }, '알림 시점을 바꿨어요');
  return true;
}

/* ───── 토스트 ───── */
let toastTimer = null;
function toast(text, action, onAction, ms = 5000) {
  const el = $('#toast');
  el.replaceChildren(h('span', null, text));
  if (action) el.append(h('button', { type: 'button', onclick: () => { onAction(); hideToast(); } }, action));
  el.hidden = false;
  // 설정 같은 창(모달)이 열려 있어도 그 위에 보이게 최상위 층(popover)으로 띄움 (지원 안 하는 브라우저는 그냥 표시)
  if (el.showPopover) { try { el.hidePopover(); } catch { /* 닫혀 있음 */ } try { el.showPopover(); } catch { /* 무시 */ } }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() {
  const el = $('#toast');
  el.hidden = true;
  if (el.hidePopover) try { el.hidePopover(); } catch { /* 닫혀 있음 */ }
}

// 설정 화면의 안내 문구(연결했어요 · 불러오는 중… · 오류)는 칸 아래 글자 대신 하단 알림으로 보여 줌
// 각 기능은 그대로 #…Msg 에 글을 쓰고, 여기서 바뀐 글을 알림으로 옮긴다
const TOAST_MSGS = ['tokenMsg', 'kcuMsg', 'feedMsg', 'canvasFileMsg', 'originMsg', 'lmsMsg', 'pushMsg', 'widgetMsg', 'calMsg', 'copyMsg', 'importMsg'];
function routeMsgsToToast() {
  for (const id of TOAST_MSGS) {
    const el = document.getElementById(id);
    if (!el) continue;
    let last = '';
    new MutationObserver(() => {
      const text = el.textContent.trim();
      if (!text || text === last) { last = text; return; }
      last = text;
      const err = el.classList.contains('err');
      toast(text, null, null, err ? 8000 : text.endsWith('…') ? 30000 : 4000);   // 진행 중 문구는 끝날 때까지
    }).observe(el, { childList: true, characterData: true, subtree: true });
  }
}

/* ───── 과제 상세 패널 ───── */
// 과목: 색 점 목록에서 고르거나 새로 추가
const subjPick = subjectPicker({
  id: 'fSubject', className: 'field-pick',
  options: () => taskSubjects(),
});
$('#fSubjectSlot').replaceWith(subjPick.el);
let lastFocus = null;

const EXAM_NAMES = ['중간고사', '기말고사', '퀴즈', '실기시험'];

// 시험: 시작 시각을 바꾸면 끝나는 시각을 같은 길이만큼 따라 옮긴다 (직접 고친 뒤에는 그대로)
const addMinutes = (hhmm, min) => {
  const [h0, m0] = hhmm.split(':').map(Number);
  const t = Math.min(23 * 60 + 59, h0 * 60 + m0 + min);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
const minutesBetween = (a, b) => {
  const [ah, am] = a.split(':').map(Number), [bh, bm] = b.split(':').map(Number);
  return bh * 60 + bm - (ah * 60 + am);
};
function autoEnd(min) {
  ui.settingEnd = true;
  setField('fEnd', addMinutes(/^\d/.test($('#fTime').value) ? $('#fTime').value : '10:30', min));
  ui.settingEnd = false;
  ui.endAuto = true;
  ui.examLength = min;
}
function renderDurations() {
  const start = /^\d/.test($('#fTime').value) ? $('#fTime').value : '10:30';
  const cur = $('#fEnd').value ? minutesBetween(start, $('#fEnd').value) : null;
  const opts = [[50, '50분'], [60, '1시간'], [75, '1시간 15분'], [90, '1시간 30분'], [120, '2시간']];
  $('#durations').replaceChildren(
    ...opts.map(([min, label]) => h('button', {
      type: 'button', 'aria-pressed': cur === min ? 'true' : 'false',
      onclick: () => { autoEnd(min); renderDurations(); },
    }, label)));
}

// 과제 / 시험 템플릿 전환
function setKind(kind, { isNew }) {
  // 할 일은 기타의 한 종류 (스마트캠퍼스 강의 영상만 할 일 그대로, 종류 고르기는 숨김)
  const lecture = ui.editingId && isLecture(state.tasks.find(t => t.id === ui.editingId));
  if (kind === 'todo' && !lecture) { kind = 'etc'; ui.etcType = etcTypes().some(e => e.id === 'todo') ? 'todo' : ui.etcType; }
  ui.kind = kind;
  const exam = kind === 'exam';
  $('#panel').classList.toggle('is-exam', exam);
  $('#panel').classList.toggle('is-etc', kind === 'etc');
  $$('#kindPicker button').forEach(b => b.setAttribute('aria-checked', b.dataset.kind === kind || (kind === 'todo' && b.dataset.kind === 'etc') ? 'true' : 'false'));
  const name = exam ? '시험' : kind === 'todo' ? '할 일' : kind === 'etc' ? '일정' : '과제';
  $('#panelTitle').textContent = isNew ? `새 ${name}` : `${name} 수정`;
  $('#fTitle').placeholder = exam ? '시험 이름' : kind === 'todo' ? '할 일 (예: 3주차 강의 듣기)' : kind === 'etc' ? '일정 이름 (비우면 종류 이름으로)' : '과제 이름';
  renderEtcPicker();
  $('#fMemo').placeholder = exam ? '시험 범위, 준비물' : '메모';
  renderDoneBtn();
  // 새로 만들 때 시각 기본값만 템플릿에 맞춤 (사용자가 바꾼 값은 유지)
  // 기타는 마감이 아니라 일정이라 '종일'(시각 없음)이 기본이고, 몇 시 일정이면 끝나는 시각도 고를 수 있음
  const etc = kind === 'etc';
  setTimePresets('fTime', exam ? ['09:00', '10:30', '12:00', '13:30', '15:00', '16:30']
    : etc ? [ALL_DAY, '09:00', '12:00', '15:00', '18:00'] : ['09:00', '12:00', '18:00', '23:59']);
  setTimePresets('fEnd', etc ? ['10:00', '12:00', '15:00', '18:00', '21:00'] : []);
  if (exam && $('#fTime').value === ALL_DAY) setField('fTime', '10:30');
  if (isNew) {
    const t = $('#fTime').value;
    if (exam && (t === '23:59' || !t)) setField('fTime', '10:30');
    if (etc && (t === '23:59' || t === '10:30' || !t)) setField('fTime', ALL_DAY);
    if (!exam && !etc && (t === '10:30' || t === ALL_DAY)) setField('fTime', '23:59');
  }
  if (exam && !$('#fEnd').value) autoEnd(60);
  // 시험에서 자동으로 채운 끝 시각은 다른 종류로 바꿀 때 비움
  if (!exam && ui.endAuto && $('#fEnd').value) { ui.settingEnd = true; setField('fEnd', ''); ui.settingEnd = false; }
  syncEndUI();
  renderDurations();
}

// 끝나는 시각 칸: 시험은 늘, 기타는 시각을 골랐을 때만 (종일이면 없음)
function syncEndUI() {
  const timed = /^\d/.test($('#fTime').value);
  const show = ui.kind === 'exam' || (ui.kind === 'etc' && timed);
  $('#panel').classList.toggle('show-end', show);
  if (ui.kind === 'etc' && !timed && $('#fEnd').value) { ui.settingEnd = true; setField('fEnd', ''); ui.settingEnd = false; }
}

/* ───── 기타 종류 고르기 · 추가 · 수정 (상세 패널 안) ───── */
const ETC_PALETTE = [...new Set([ETC_DEFAULT_COLOR, ...SUBJECT_PALETTE])];
function renderEtcPicker() {
  const box = $('#etcPicker');
  if (!box) return;
  box.hidden = ui.kind !== 'etc' || $('#kindPicker').hidden;
  if (box.hidden) { box.replaceChildren(); return; }
  const list = etcTypes();
  const edit = ui.etcEdit;
  if (edit) {
    const fixed = edit.id === VIDEO_TYPE.id;        // 영상 시청은 강의 영상에 쓰는 종류라 이름 · 삭제는 그대로
    const name = h('input', { type: 'text', class: 'etc-name', maxlength: 20, value: edit.name || '', placeholder: '종류 이름 (예: 휴강)', 'aria-label': '종류 이름', autocomplete: 'off', disabled: fixed });
    const msg = h('p', { class: 'msg err' });
    const save = () => {
      const n = name.value.trim();
      if (!n) { msg.textContent = '이름을 적어 주세요'; name.focus(); return; }
      if (list.some(e => e.name === n && e.id !== edit.id)) { msg.textContent = '이미 있는 종류예요'; name.select(); return; }
      const id = edit.id || Math.random().toString(36).slice(2, 10);
      const item = { id, name: n, color: edit.color, ...(edit.hide ? { hide: true } : {}) };
      const next = edit.id ? list.map(e => (e.id === id ? item : e)) : [...list, item];
      ui.etcType = id; ui.etcEdit = null;
      saveEtcTypes(next);
    };
    name.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ui.etcEdit = null; renderEtcPicker(); }
    });
    name.addEventListener('input', () => { edit.name = name.value; });
    box.replaceChildren(h('div', { class: 'etc-edit', style: { '--e': edit.color } },
      h('div', { class: 'etc-edit-top' }, h('i', { class: 'etc-dot' }), name),
      h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': '종류 색' },
        ETC_PALETTE.map(c => h('button', {
          type: 'button', class: 'swatch', role: 'radio', 'aria-checked': edit.color.toUpperCase() === c.toUpperCase() ? 'true' : 'false',
          style: { '--s': c }, 'aria-label': `색 ${c}`, onclick: () => { edit.color = c; edit.name = name.value; edit.hide = box.querySelector('.etc-hide input')?.checked; renderEtcPicker(); },
        }))),
      h('label', { class: 'etc-hide' },
        h('input', { type: 'checkbox', checked: !!edit.hide, onchange: e => { edit.hide = e.target.checked; } }),
        h('span', null, '목록에는 안 보이게 (캘린더 · 위젯에만)')),
      msg,
      h('div', { class: 'etc-actions' },
        edit.id && !fixed ? h('button', { type: 'button', class: 'btn sm ghost danger-text', onclick: async () => {
          if (!(await confirmDialog({ title: `"${edit.name || '종류'}"를 지울까요?`, message: "이 종류로 만든 일정은 그냥 '기타'가 돼요.", confirmText: '지우기', danger: true }))) return;
          if (ui.etcType === edit.id) ui.etcType = null;
          ui.etcEdit = null;
          saveEtcTypes(list.filter(e => e.id !== edit.id));
        } }, '지우기') : null,
        h('button', { type: 'button', class: 'btn sm', onclick: () => { ui.etcEdit = null; renderEtcPicker(); } }, '취소'),
        h('button', { type: 'button', class: 'btn sm primary', onclick: save }, edit.id ? '저장' : '추가'))));
    requestAnimationFrame(() => { if (document.activeElement !== name) name.focus(); });
    return;
  }
  const chip = e => h('button', {
    type: 'button', class: 'etc-chip', role: 'radio', 'aria-checked': ui.etcType === e.id ? 'true' : 'false', style: { '--e': e.color },
    onclick: () => { ui.etcType = ui.etcType === e.id ? null : e.id; renderEtcPicker(); },
  }, h('i', { class: 'etc-dot' }), e.name);
  const cur = list.find(e => e.id === ui.etcType);
  box.replaceChildren(h('div', { class: 'etc-chips', role: 'radiogroup', 'aria-label': '기타 종류' },
    list.map(chip),
    cur ? h('button', { type: 'button', class: 'etc-chip ghost', title: `${cur.name} 수정`, onclick: () => { ui.etcEdit = { ...cur }; renderEtcPicker(); } }, '수정') : null,
    h('button', { type: 'button', class: 'etc-chip ghost', onclick: () => { ui.etcEdit = { id: null, name: '', color: ETC_DEFAULT_COLOR }; renderEtcPicker(); } }, list.length ? '+ 종류' : '+ 종류 만들기 (예: 휴강)')));
}
async function saveEtcTypes(next) {
  const prev = savedEtcTypes();
  setEtcTypes(next); storage.set(ETC_KEY, JSON.stringify(next));
  renderEtcPicker(); renderAll();
  try { const out = await api.setEtcTypes(state.code, next); setEtcTypes(out); storage.set(ETC_KEY, JSON.stringify(out)); renderAll(); }
  catch (e) { setEtcTypes(prev); storage.set(ETC_KEY, JSON.stringify(prev)); renderEtcPicker(); renderAll(); toast(errText(e)); }
}

function openPanel(task, presetDay, kind) {
  if (ui.screen && wideMq.matches) closeSettings();   // 오른쪽 창은 하나만
  lastFocus = document.activeElement;
  ui.editingId = task ? task.id : null;
  $('#panelSave').textContent = task ? '저장' : '추가';
  $('#panelDelete').hidden = !task;
  $('#panelMsg').textContent = '';
  $('#fTitle').value = task ? task.title : '';
  subjPick.set(task ? task.subject || '' : (state.prefs.subject || ''));
  const due = task ? new Date(task.due) : (presetDay ? new Date(presetDay) : addDays(startOfDay(new Date()), 7));
  $('#fDate').value = toDateInput(due);
  $('#fTime').value = task ? (task.allDay ? ALL_DAY : toTimeInput(due)) : (kind === 'etc' ? ALL_DAY : '23:59');
  ui.endAuto = !(task && task.endAt);
  $('#fStar').checked = !!(task && task.starred);
  $('#fDone').checked = !!(task && task.done);
  $('#fRepeat').value = '0';
  $('#repeatRow').hidden = !!task;
  renderStarBtn();
  $('#fMemo').value = task ? task.memo || '' : '';
  $('#fLocation').value = task ? task.location || '' : '';
  $('#fEnd').value = task && task.endAt ? toTimeInput(new Date(task.endAt)) : '';
  refreshPickLabels();
  ui.etcType = task && task.kind === 'etc' ? task.etcType || null : null;
  ui.etcEdit = null;
  setKind(task ? (isExam(task) ? 'exam' : ['todo', 'etc'].includes(task.kind) ? task.kind : 'assignment') : (kind || 'assignment'), { isNew: !task });
  // 스마트캠퍼스 과제도 종류(과제 · 시험 · 기타)를 바꿀 수 있음. 강의 영상은 동기화가 영상으로 다뤄서 '기타'로 고정
  const lockKind = !!(task && isLecture(task));
  $('#kindPicker').hidden = false;
  $('#kindPicker').classList.toggle('locked', lockKind);
  $$('#kindPicker button').forEach(b => { b.disabled = lockKind; b.title = lockKind ? '스마트캠퍼스 강의 영상은 종류를 바꿀 수 없어요' : ''; });
  $('#fStudyBtn').hidden = !task || !!task.done || groupOf(task) === 'done';
  $('#examNames').replaceChildren(...EXAM_NAMES.map(n => h('button', {
    type: 'button', onclick: () => { $('#fTitle').value = n; $('#fTitle').focus(); },
  }, n)));

  const note = $('#panelNote');
  if (task && task.source === 'canvas') {
    note.hidden = false;
    // 이름 아래 한 줄: 어디서 왔는지 + 스마트캠퍼스에서 열기
    const ext = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5L7 9"/></svg>';
    const kcu = task.id.startsWith('canvas-kcu-');
    const where = kcu ? '사이버대' : '스마트캠퍼스';
    const a = task.link ? h('a', { href: task.link, target: '_blank', rel: 'noopener noreferrer' }, `${where}에서 열기`) : null;
    if (a) a.insertAdjacentHTML('beforeend', ext);
    fill(note, h('span', { class: 'pn-src' }, task.kind === 'todo' ? `${where} 강의 영상` : isExam(task) ? `${where} 시험` : `${where} 과제`), a);
  } else note.hidden = true;

  // 스마트캠퍼스에 제출한 기록
  const sub = $('#panelSubmission');
  if (task && (task.submittedAt || task.submission)) {
    const files = task.submission?.files || [];
    sub.hidden = false;
    fill(sub,
      h('div', { class: 'sub-top' },
        h('p', { class: 'sub-head' }, task.submittedAt ? `${fmtDate(new Date(task.submittedAt))} 제출` : '제출함'),
        // 파일은 스마트캠퍼스 로그인이 있어야 받을 수 있어서, 받는 곳(과제 화면)으로 보냄
        task.link && files.length ? h('a', { class: 'sub-open', href: task.link, target: '_blank', rel: 'noopener noreferrer', title: '스마트캠퍼스 과제 화면에서 제출한 파일을 받을 수 있어요' }, '파일 받기') : null),
      files.length ? h('ul', null, files.map(f => h('li', null,
        h('span', { class: 'fname' }, f.name), f.size != null ? h('span', { class: 'fsize' }, fmtSize(f.size)) : null))) : null,
      task.submission?.url ? h('p', null, '제출한 링크: ', h('a', { href: task.submission.url, target: '_blank', rel: 'noopener noreferrer' }, task.submission.url)) : null,
      !files.length && task.submission?.type === 'online_text_entry' ? h('p', { class: 'muted' }, '글로 직접 입력해 제출했어요') : null,
    );
  } else sub.hidden = true;

  const meta = [];
  if (task && task.createdAt) meta.push(`만든 날 ${fmtDate(new Date(task.createdAt), false)}`);
  if (task && task.done && task.doneAt) meta.push(`완료한 날 ${fmtDate(new Date(task.doneAt), false)}`);
  $('#panelMeta').textContent = meta.join(' · ');

  $('#scrim').hidden = false;
  $('#panel').hidden = false;
  document.documentElement.classList.add('sheet-open');
  if (task) $('#panel').focus(); else $('#fTitle').focus();
}

function closePanel() {
  closePicker(false);
  $('#panel').hidden = true;
  document.documentElement.classList.remove('sheet-open');
  $('#scrim').hidden = true;
  ui.editingId = null;
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
}

function renderStarBtn() {
  const on = $('#fStar').checked;
  $('#fStarBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
  $('#fStarBtn').title = on ? '중요 표시 해제' : '중요 표시';
}

// 과제만: 제출 완료 / 완료 취소 (시험은 시간이 지나면 저절로 끝난 일정으로)
function renderDoneBtn() {
  const btn = $('#fDoneBtn');
  const show = !!ui.editingId && ui.kind !== 'exam';
  btn.hidden = !show;
  if (!show) return;
  const done = $('#fDone').checked;
  btn.classList.toggle('is-done', done);
  const t = state.tasks.find(x => x.id === ui.editingId);
  btn.textContent = done ? '완료 취소' : ((t && t.missing) || ui.kind === 'todo' || ui.kind === 'etc' ? '완료로 표시' : '제출 완료');
}

function savePanel() {
  let title = $('#fTitle').value.trim();
  const msg = $('#panelMsg');
  msg.className = 'msg err';
  // 기타: 이름을 비우면 고른 종류 이름으로 (예: 휴강)
  if (!title && ui.kind === 'etc') title = etcTypes().find(e => e.id === ui.etcType)?.name || '';
  if (!title && ui.kind === 'etc') { msg.textContent = '일정 이름을 적거나 종류를 골라 주세요'; $('#fTitle').focus(); return; }
  if (!title) { msg.textContent = ui.kind === 'exam' ? '시험 이름을 적어 주세요' : ui.kind === 'todo' ? '할 일을 적어 주세요' : '과제명을 적어 주세요'; $('#fTitle').focus(); return; }
  if (!$('#fDate').value) { msg.textContent = '날짜를 골라 주세요'; $('#fDateBtn').focus(); return; }
  const allDay = $('#fTime').value === ALL_DAY && ui.kind !== 'exam';
  const etcKind = ui.kind === 'etc';
  const due = new Date(`${$('#fDate').value}T${allDay ? '23:59:59' : ($('#fTime').value || '23:59')}`);
  if (isNaN(due)) { msg.textContent = ui.kind === 'etc' || ui.kind === 'exam' ? '날짜와 시각을 다시 확인해 주세요' : '마감 날짜를 다시 확인해 주세요'; return; }
  const isNew = !ui.editingId;
  const exam = ui.kind === 'exam';
  let endAt = null;
  if ((exam || (etcKind && !allDay)) && $('#fEnd').value) {
    const end = new Date(`${$('#fDate').value}T${$('#fEnd').value}`);
    // 자동으로 채운 끝 시각이 하루를 넘겨 잘렸으면(예: 23:59 시작) 끝 시각 없이 저장
    if (end <= due && !ui.endAuto) { msg.textContent = '끝나는 시각이 시작보다 빨라요'; $('#fEndBtn').focus(); return; }
    endAt = end > due ? end.toISOString() : null;
  }
  const fields = {
    kind: exam ? 'exam' : ['todo', 'etc'].includes(ui.kind) ? ui.kind : 'assignment',
    etcType: ui.kind === 'etc' ? ui.etcType || null : null,
    allDay,
    title: title.slice(0, 200),
    subject: subjPick.value.slice(0, 40),
    due: due.toISOString(),
    endAt,
    location: exam ? $('#fLocation').value.trim().slice(0, 100) : '',
    starred: $('#fStar').checked,
    memo: $('#fMemo').value.slice(0, 2000),
  };
  if (!isNew) {
    const prev = state.tasks.find(t => t.id === ui.editingId);
    fields.done = $('#fDone').checked;
    if (prev && fields.done !== !!prev.done) fields.doneAt = fields.done ? new Date().toISOString() : null;
  }
  saveTask(fields, ui.editingId);
  rememberSubject(fields.subject);
  // 매주 반복: 같은 요일 · 같은 시각으로 이어서 만든다
  let repeats = 0;
  if (isNew) {
    const r = $('#fRepeat').value;
    // '학기 끝까지': 지금 보는 분류(없으면 마감이 든 학기)의 끝 날까지
    const g = groupById(activeGroupId() || currentGroupId());
    const until = r === 'end' ? (g && g.end ? new Date(`${g.end}T23:59:59`) : semesterRange(semesterOf(due)).end) : null;
    const count = r === 'end' ? 30 : Number(r) || 0;
    for (let i = 1; i < count; i++) {
      const d = new Date(due.getTime() + 7 * i * DAY);   // 시각 그대로 7일씩 (한국은 서머타임 없음)
      if (until && d > until) break;
      saveTask({ ...fields, due: d.toISOString(), endAt: endAt ? new Date(new Date(endAt).getTime() + 7 * i * DAY).toISOString() : null });
      repeats++;
    }
  }
  closePanel();
  if (isNew) toast(repeats ? `"${title}" ${exam ? '시험을' : '과제를'} 매주 ${repeats + 1}번 추가했어요` : `"${title}" ${exam ? '시험을' : '과제를'} 추가했어요`);
}

function deleteFromPanel() {
  const id = ui.editingId;
  const t = removeTask(id);
  closePanel();
  if (t) toast(`"${t.title}" ${isExam(t) ? '시험을' : '과제를'} 삭제했어요`, '되돌리기', () => undoRemove(id));
}

/* ───── 설정 ───── */
let codeShown = false;
const mask = c => `${c.slice(0, 5)}-•••••-•••••-${c.slice(-5)}`;

// 설정 첫 화면 위쪽의 "내 보드" 카드: 닉네임 · 보드 코드(가림) · 친구 코드 · 상태 요약
let meShown = false, meHideTimer = null;
function hideMeCode() { meShown = false; clearTimeout(meHideTimer); }
function paintMe() {
  if (!$('#setMe') || $('#settings').hidden) return;     // 설정 화면이 열려 있을 때만
  const s = studySummary();
  const nick = s.nickname;
  const letter = nick ? [...nick][0] : 'S';
  $('#cardAv').textContent = letter;
  $('#cardName').textContent = nick || '내 보드';
  $('#meAv').textContent = letter;
  $('#meName').textContent = nick || '내 보드';
  $('#meSub').textContent = nick ? '내 프로필' : 'S-DAY 보드';
  $('#meNick').hidden = !!nick || !s.loaded;
  const has = !!state.code;
  $('#meCode').textContent = !has ? '이 기기엔 코드가 없어요' : meShown ? state.code : mask(state.code);
  $('#meCodeShow').hidden = !has;
  $('#meCodeCopy').hidden = !has;
  $('#meCodeShow').textContent = meShown ? '숨기기' : '보기';
  $('#meFriendRow').hidden = !s.friendCode;
  $('#meFriend').textContent = s.friendCode;
  const l = state.lms;
  $('#meSchool').textContent = l.connected || l.kcu ? '연동됨' : '연동 안 됨';
  $('#mePush').textContent = pushSupport() === 'ok' && push.subscribed ? `켜짐 · ${leadText(push.leads)}` : '꺼짐';
  $('#meToday').textContent = s.loaded ? fmtSpent(s.today) : '불러오는 중…';
  $('#meStreak').textContent = !s.loaded ? '불러오는 중…' : s.streak > 0 ? `${s.streak}일 연속` : '아직 없어요';
}
// 설정 → AI 연결: 서버 주소와 Muse 클라이언트 ID는 서버가 알려 주는 공개 값(없으면 이 주소로 짐작)
let aiCfg = null;
// 미리보기 배포에는 서버 설정이 없어서 주소를 못 받을 수 있다. 그래도 안내에는 서비스 주소를 보여 준다
const AI_SERVER_URL = 'https://s-day-board.vercel.app/api/mcp';
function paintAi() {
  $('#aiUrl').textContent = aiCfg?.resource || AI_SERVER_URL;
  const muse = aiCfg?.clients?.find(c => c.name === 'Muse');
  $('#aiMuseRow').hidden = !!aiCfg && !muse;          // 불러온 설정에 Muse가 없으면 줄을 숨김
  $('#aiMuseId').textContent = muse ? muse.client : '불러오지 못했어요 · 잠시 뒤 다시 열어 주세요';
  $('#aiMuseCopy').hidden = !muse;
}
async function loadAiGuide() {
  paintAi();
  if (aiCfg) return;
  try {
    const r = await fetch('/api/mcp-config', { headers: { Accept: 'application/json' } });
    if (r.ok) { aiCfg = await r.json(); paintAi(); }
  } catch { /* 주소만 보여 줌 */ }
}
/* ───── 구글 · 카카오 계정 연결 (복구용, 선택) ───── */
let accountProviders = null;        // null = 아직 모름, 아니면 연결된 로그인 종류 목록(['google', 'kakao'])
const accountError = e => ({
  board_owned: '이 보드에는 같은 종류의 다른 계정이 이미 연결돼 있어요', too_many_boards: '한 계정에는 보드를 20개까지 연결할 수 있어요',
  invalid_code: '보드 코드를 확인해 주세요', not_owner: '이 계정의 보드가 아니에요', not_signed_in: '로그인이 끝나지 않았어요', unsupported_provider: '이 로그인 방식은 쓸 수 없어요',
}[e.message] || '계정 작업을 마치지 못했어요. 잠시 뒤 다시 해 주세요');
function paintAccount() {
  const card = $('#acctRow');
  if (!card) return;
  card.hidden = isEmbedded;                       // 노션 안에서는 로그인 화면이 열리지 않는다
  const st = $('#acctState');
  card.querySelectorAll('[data-provider]').forEach(btn => {
    const on = !!accountProviders?.includes(btn.dataset.provider);
    btn.hidden = accountProviders === null;
    btn.textContent = on ? '연결됨' : '연결';
    btn.classList.toggle('linked', on);
    btn.title = on ? '누르면 연결을 해제해요' : '';
  });
  st.textContent = accountProviders === null ? '불러오는 중…' : '코드를 잃어도 이 계정으로 되찾아요';
}
async function loadAccount() {
  accountProviders = null; paintAccount();
  try { accountProviders = (await api.accountState(state.code))?.providers || []; }
  catch { $('#acctState').textContent = '상태를 불러오지 못했어요'; return; }
  paintAccount();
}
const loginOrToast = (purpose, anchor) => openChoice({
  anchor, title: '로그인 방법', value: null,
  options: Object.entries(PROVIDERS).map(([value, label]) => ({ value, label })),
  onPick: provider => startLogin(provider, purpose).catch(() => toast('이 환경에서는 로그인을 쓸 수 없어요')),
});
const boardLine = b => `일정 ${b.tasks}개${b.nickname ? ` · ${b.nickname}` : ''}${b.lastEdit ? ` · 최근 수정 ${new Date(b.lastEdit).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })}` : ''}`;
const pickBoard = boards => new Promise(resolve => openChoice({
  anchor: $('#btnRecover'), title: '되찾을 보드', value: null,
  options: boards.map(b => ({ value: b.id, label: boardLine(b) })), onPick: id => resolve(boards.find(b => b.id === id)),
}));
async function recoverBoard(r) {
  const boards = await callAs(r.token, 'dday_account_boards', {});
  if (!boards.length) { toast(`${r.email || '이 계정'}에 연결된 보드가 없어요`); return; }
  const pick = boards.length === 1 ? boards[0] : await pickBoard(boards);
  if (!pick) return;
  if (!await confirmDialog({ title: '이 보드를 되찾을까요?', message: `${boardLine(pick)} · 보드 코드가 새로 만들어지고 이전 코드는 더 쓸 수 없어요.`, confirmText: '되찾기' })) return;
  const code = await callAs(r.token, 'dday_account_recover', { p_board: pick.id });
  await connect(code);               // 이 기기에 저장되니, 창을 닫아도 설정 → 내 프로필에서 다시 볼 수 있다
  if (await confirmDialog({ title: '새 보드 코드', message: `${code} · 다른 기기에서도 이 코드로 열 수 있어요. 안전한 곳에 적어 두세요.`, confirmText: '복사', cancelText: '닫기' }))
    navigator.clipboard?.writeText(code).then(() => toast('보드 코드를 복사했어요'), () => {});
}
async function finishAuthReturn() {
  let r;
  try { r = await finishLogin(); } catch { r = { error: 'network' }; }
  if (!r) return;
  if (r.error) { toast('로그인을 끝내지 못했어요'); return; }
  try {
    if (r.purpose === 'link') {
      if (!state.code) { toast('열려 있는 보드가 없어 연결하지 못했어요'); return; }
      await callAs(r.token, 'dday_account_link', { p_code: state.code });
      accountProviders = null;
      openSettings('profile');
      toast(`계정을 연결했어요${r.email ? ` · ${r.email}` : ''}`);
    } else if (r.purpose === 'recover') await recoverBoard(r);
  } catch (e) { toast(accountError(e)); }
  finally { callAs(r.token, 'dday_account_forget', {}).catch(() => {}); }   // 연결된 보드가 없으면 계정 기록을 남기지 않는다
}

async function copyPlain(text, note) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* 노션 안에서는 막힐 수 있음 */ }
  toast(ok ? note : '복사하지 못했어요. 코드를 보이게 한 뒤 직접 복사해 주세요');
}

// 설정은 화면: 첫 화면은 항목 상자(2열), 항목을 누르면 그 항목만
const normalizePage = tab => { tab = { cal: 'push' }[tab] || tab; return SETTINGS_PAGES[tab] ? tab : null; };
function paintSettingsPage() {
  const page = ui.settingsPage;
  if (ui.screen === 'settings') history.replaceState(null, '', `#${curHash()}`);
  $('#setHome').hidden = !!page;
  $('#setPages').hidden = !page;
  if (page !== 'profile') hideMeCode();
  $$('#settings .set-group').forEach(g => { g.hidden = g.dataset.tab !== page || (g.id === 'feedbackAdmin' && !fbAdmin); });
  if (page === 'colors') renderColors();
  if (page === 'ai') loadAiGuide();
  if (page === 'profile') loadAccount();
  renderScreenBar();
  window.scrollTo(0, 0);
}
function openSettingsPage(page) { ui.settingsPage = normalizePage(page); paintSettingsPage(); }
// 웹에서는 위쪽 줄(뒤로가기 · 제목 · 버튼)이 창 맨 위로 옮겨 가고, 폰에서는 상단바에 있다
let screenBarHome = null;
function placeScreenBar(screen) {
  const bar = $('#screenBar');
  if (!bar) return;
  screenBarHome ??= { parent: bar.parentElement, next: bar.nextElementSibling };
  const host = screen === 'friends' ? $('#viewFriends') : screen === 'settings' ? $('#settings') : null;
  if (host) { if (bar.parentElement !== host) host.prepend(bar); }
  else if (bar.parentElement !== screenBarHome.parent) screenBarHome.parent.insertBefore(bar, screenBarHome.next);
}
function renderScreenBar() {
  const f = ui.screen === 'friends';
  const ft = f ? friendsTab() : 'rank';
  const home = f && ft === 'rank';                 // 친구 첫 화면(랭킹): 왼쪽 내 프로필, 오른쪽 목록 · 신청 버튼
  $('#screenTitle').textContent = f ? FRIEND_TITLES[ft] : (ui.settingsPage ? SETTINGS_PAGES[ui.settingsPage] : '설정');
  $('#screenTitle').hidden = home;
  $('#btnFriendMe').hidden = !home;
  $('#screenActions').hidden = !home;
  // 폰: 설정은 항상 뒤로가기(항목 → 첫 화면 → 이전 화면). 웹의 창은 ✕로 닫으니 항목 안에서만 뒤로가기
  $('#screenBack').hidden = f ? home : (wideMq.matches && !ui.settingsPage);
}
const settingsOpen = () => ui.screen === 'settings';
function closeSettings() { setView(state.prefs.mode === 'study' ? studyTab() : state.prefs.view); }
function openSettings(tab) {
  colorScope = undefined; groupEdit = null; colorOpen = null;
  ui.settingsPage = typeof tab === 'string' ? normalizePage(tab) : null;
  codeShown = false; hideMeCode();
  $('#codeText').value = mask(state.code);
  $('#btnShowCode').textContent = '보기';
  ['#feedMsg', '#tokenMsg', '#kcuMsg', '#lmsMsg', '#importMsg', '#copyMsg'].forEach(s => { $(s).textContent = ''; });
  $('#pushMsg').textContent = ''; tokenEditing = false; kcuEditing = false;
  renderLms(); renderPush(); applyTheme(); prepareCanvasSettings();
  ui.screen = 'settings';
  history.replaceState(null, '', `#${curHash()}`);
  renderView();
  paintSettingsPage();
  loadLms(); loadPush(); loadCalendar(); loadWidget(); loadFeedbackAdmin();
  paintMe();
  loadStudy().then(paintMe);
}

// 복사: 잘 되면 누른 버튼이 잠깐 "복사됨 ✓"으로 바뀜 (아래 안내 줄 없이). 막히면 글자를 골라 두고 안내
async function copyText(text, input, msgEl, btn) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* 노션 안에서는 막힐 수 있음 */ }
  if (!ok) {
    const prev = input.value;
    input.value = text; input.focus(); input.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    if (ok && input.id === 'codeText') input.value = prev;
  }
  if (ok && btn) {
    msgEl.textContent = '';
    flashButton(btn, '복사됨');
    return;
  }
  msgEl.className = ok ? 'msg ok' : 'msg';
  msgEl.textContent = ok ? '복사했어요' : '선택해 뒀어요. Ctrl+C(⌘+C)로 복사하세요';
}
function flashButton(btn, label) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  clearTimeout(btn._flash);
  btn.textContent = `${label} ✓`;
  btn.classList.add('flash-ok');
  btn._flash = setTimeout(() => { btn.textContent = btn.dataset.label; btn.classList.remove('flash-ok'); delete btn.dataset.label; }, 1600);
}

// 해제 같은 되돌리기 어려운 버튼: 누르면 먼저 확인 창
function confirmClick(btn, opts, action) {
  btn.addEventListener('click', async () => { if (await confirmDialog({ danger: true, ...opts })) action(); });
}

async function runLmsSync(button, { quiet = false } = {}) {
  if (button) { button.disabled = true; button.classList.add('spinning'); }
  try {
    const r = await lmsSync();
    const parts = [];
    if (r.added) parts.push(`새 과제 ${r.added}개`);
    if (r.updated) parts.push(`바뀐 과제 ${r.updated}개`);
    if (parts.length) toast(`스마트캠퍼스에서 ${parts.join(', ')}를 가져왔어요`);
    else if (!quiet) toast('스마트캠퍼스에 새로운 과제가 없어요');
    else toast('최신 상태예요');
  } catch (e) {
    toast(errText(e));
  } finally {
    if (button) { button.disabled = false; button.classList.remove('spinning'); }
  }
}

/* ───── 스마트캠퍼스 전체 가져오기 ───── */
let pendingImport = null;   // 보드 연결 전에 받은 데이터

function prepareCanvasSettings() {
  $('#bookmarklet').href = bookmarkletSource(location.href.split('#')[0]);
  const r = semesterRange(semesterOf(new Date()));
  const d = x => toDateInput(x);
  $('#plannerUrl').textContent =
    `${lmsOrigin()}/api/v1/planner/items?start_date=${d(r.start)}&end_date=${d(r.end)}&per_page=100`;
}

function showImport(items) {
  if (!state.code) {
    pendingImport = items;
    const m = $('#connectMsg'); m.className = 'msg';
    m.textContent = `스마트캠퍼스 과제 ${items.length}개를 받았어요. 보드를 열면 바로 가져올게요.`;
    return;
  }
  pendingImport = items;
  const s = summarize(items, new Set(state.tasks.map(t => t.id)));
  const parts = [`과제 ${s.total}개를 찾았어요`];
  parts.push(s.fresh ? `새로 추가될 과제 ${s.fresh}개` : '모두 이미 있는 과제예요');
  if (s.submitted) parts.push(`제출한 과제 ${s.submitted}개는 완료로 표시해요`);
  if (s.files) parts.push(`제출 파일 ${s.files}개의 이름도 함께 저장해요`);
  $('#importSummary').textContent = parts.join('. ') + '.';
  const now = new Date();
  $('#importPreview').replaceChildren(...items.slice().sort((a, b) => new Date(b.due) - new Date(a.due)).slice(0, 12).map(it =>
    h('li', null,
      h('span', { class: 'ip-title' }, it.title),
      h('span', { class: 'ip-meta' },
        [it.subject, fmtDate(new Date(it.due), false),
         'submitted' in it ? (it.submitted ? '제출함' : (new Date(it.due) < now ? '안 냄' : '아직 안 냄')) : null,
         it.submission?.files?.length ? it.submission.files.map(f => f.name).join(', ') : null,
        ].filter(Boolean).join(' · ')))));
  if (items.length > 12) $('#importPreview').append(h('li', { class: 'ip-more' }, `외 ${items.length - 12}개`));
  $('#importDialogMsg').textContent = '';
  if (!$('#importDialog').open) $('#importDialog').showModal();
}

async function confirmImport() {
  const btn = $('#importConfirm'), msg = $('#importDialogMsg');
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '가져오는 중…';
  try {
    const r = await canvasImport(pendingImport);
    pendingImport = null;
    $('#importDialog').close();
    const parts = [];
    if (r.added) parts.push(`새 과제 ${r.added}개`);
    if (r.updated) parts.push(`업데이트 ${r.updated}개`);
    toast(parts.length ? `스마트캠퍼스에서 ${parts.join(', ')}를 반영했어요` : '이미 모두 반영되어 있어요');
    if (location.hash === '#import') history.replaceState(null, '', `#${curHash()}`);
  } catch (e) {
    msg.className = 'msg err'; msg.textContent = errText(e);
  } finally { btn.disabled = false; }
}

function handleCanvasPayload(data) {
  try {
    const items = parseCanvasData(data);
    if (!items.length) { toast('가져올 과제가 없어요. 수강 중인 과목이 있는지 확인해 주세요'); return; }
    showImport(items);
  } catch (e) {
    toast(errText(e));
  }
}

/* ───── 전체 그리기 ───── */
function showScreens() {
  $('#viewConnect').hidden = !!state.code;
  $('#viewApp').hidden = !state.code;
}

function renderAll() {
  showScreens();
  if (!state.code) return;
  setSubjects(state.tasks.map(t => t.subject));
  renderSemester(); renderNext(); renderRail(); renderView(); renderStatus(); renderLms();
}

subscribe(what => {
  if (what && what.type === 'disconnected') {
    const m = $('#connectMsg'); m.className = 'msg err'; m.textContent = what.reason; return;
  }
  if (what === 'status') { renderStatus(); return; }
  if (what === 'board' && state.code && pendingImport) setTimeout(() => showImport(pendingImport), 0);
  if (what === 'board' && state.code) loadColors();
  if (what === 'tasks' || what === 'board') ensureTerms();      // 새 학기 일정이 들어오면 그 학기 분류을 만든다
  if (what === 'lms') { renderLms(); renderNext(); loadNotices(); return; }
  if (what === 'prefs') { applyTheme(); renderSemester(); renderNext(); renderRail(); renderView(); return; }
  renderAll();
});

// 분류가 바뀌면 (다른 곳에서 고친 것 포함) 한 번만 다시 그림
let groupsRaf = 0;
onGroupsChange(err => {
  if (err) { toast(errText(err)); return; }
  if (groupsRaf) return;
  groupsRaf = requestAnimationFrame(() => { groupsRaf = 0; if (!state.code) return; renderAll(); if (settingsOpen() && ui.settingsPage === 'colors') renderColors(); });
});

/* ───── 이벤트 연결 ───── */
function bind() {
  // 연결 화면
  $('#btnCreate').addEventListener('click', async () => {
    const btn = $('#btnCreate'), msg = $('#createMsg');
    btn.disabled = true; msg.className = 'msg'; msg.textContent = '보드를 만드는 중…';
    try {
      const code = await createBoard();
      msg.textContent = '';
      $('#newCodeText').value = code;
      $('#newCodeDialog').showModal();
    } catch (e) {
      msg.className = 'msg err'; msg.textContent = errText(e);
    } finally { btn.disabled = false; }
  });
  const doConnect = async () => {
    const btn = $('#btnConnect'), msg = $('#connectMsg');
    btn.disabled = true; msg.className = 'msg'; msg.textContent = '보드를 여는 중…';
    try { await connect($('#inCode').value); msg.textContent = ''; $('#inCode').value = ''; }
    catch (e) {
      msg.className = 'msg err';
      msg.textContent = e.message === 'short_code' ? '보드 코드 20자를 모두 입력해 주세요' : errText(e);
    } finally { btn.disabled = false; }
  };
  $('#btnConnect').addEventListener('click', doConnect);
  $('#inCode').addEventListener('keydown', e => { if (e.key === 'Enter') doConnect(); });
  $('#btnCopyNew').addEventListener('click', () => copyText(state.code, $('#newCodeText'), $('#copyNewMsg'), $('#btnCopyNew')));
  $('#btnNewCodeOk').addEventListener('click', () => $('#newCodeDialog').close());

  // 상단
  $('#scopeBtn').addEventListener('click', () => { scopeOpen = !scopeOpen; renderSemester(); });
  document.addEventListener('pointerdown', e => {
    if (scopeOpen && !$('#scopeWrap').contains(e.target)) { scopeOpen = false; renderSemester(); }
  }, true);
  $('#scopeWrap').addEventListener('keydown', e => {
    if (e.key === 'Escape' && scopeOpen) { e.stopPropagation(); scopeOpen = false; renderSemester(); $('#scopeBtn').focus(); }
  });
  $$('.views button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
  $$('#modeBtn .ms-opt').forEach(o => o.addEventListener('click', () => { if ((o.dataset.m === 'study') !== (state.prefs.mode === 'study')) toggleMode(); }));
  $('#btnFriends').addEventListener('click', () => setView('friends'));
  $('#topTitle').addEventListener('click', () => $('#fltSlot .flt-btn')?.click());
  // 폰 아래 탭바: 일정 · 공부는 위쪽 탭과 같은 동작
  $$('#tabbar button').forEach(b => b.addEventListener('click', () => {
    const go = b.dataset.go;
    if (go === 'list' || go === 'calendar') setView(go);
    else if (go === 'study') { if (!(isStudying() && !ui.screen)) setView(studyTab()); }
    else if (go === 'friends') setView('friends');
    else openSettings();
  }));
  initSwipe();
  routeMsgsToToast();
  // 피드백: 종류 고르고 글을 적어 보냄 (실패하면 쓴 글은 그대로)
  $('#feedbackForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#feedbackSend'), msg = $('#feedbackMsg'), text = $('#feedbackText').value.trim();
    if (!text) { msg.className = 'msg err'; msg.textContent = '내용을 적어 주세요'; return; }
    btn.disabled = true; msg.className = 'msg'; msg.textContent = '보내는 중…';
    try {
      await api.feedback(state.code, 'etc', text, $('#feedbackContact').value.trim(), navigator.userAgent.slice(0, 280));
      $('#feedbackText').value = ''; msg.textContent = '';
      toast('보내 주셔서 고마워요');
    } catch (err) { msg.className = 'msg err'; msg.textContent = errText(err); }
    finally { btn.disabled = false; }
  });
  // 창(설정 · 친구 · 공지 · 과목 수정 등) 바깥을 누르면 닫기
  // 창 안에서 누르기 시작해 바깥에서 뗀 경우(글자 고르기 등)는 닫지 않음
  // (새 보드 코드 안내는 꼭 읽어야 해서 제외)
  $$('dialog:not(#newCodeDialog)').forEach(d => {
    let downOutside = false;
    const outside = e => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    d.addEventListener('pointerdown', e => { downOutside = e.target === d && outside(e); });
    d.addEventListener('click', e => {
      if (downOutside && e.target === d && outside(e)) d.close();
      downOutside = false;
    });
  });
  $('#search').addEventListener('input', e => { ui.query = e.target.value; renderView(); });
  // 검색은 평소엔 아이콘, 누르면 상단을 덮는 입력 칸
  $('#btnSearch').addEventListener('click', openSearch);
  $('#searchClose').addEventListener('click', closeSearch);
  $('#search').addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeSearch(); } });
  $$('#setHome .set-tile').forEach(b => b.addEventListener('click', () => openSettingsPage(b.dataset.page)));
  $('#setMe').addEventListener('click', () => openSettingsPage('profile'));
  $('#screenClose').addEventListener('click', closeSettings);
  wideMq.addEventListener('change', () => { if (ui.screen) renderView(); });
  $('#screenBack').addEventListener('click', () => {
    if (ui.screen === 'friends') setFriendTab('rank');
    else if (ui.settingsPage) { ui.settingsPage = null; paintSettingsPage(); }
    else closeSettings();
  });
  $('#btnFriendList').addEventListener('click', () => setFriendTab('list'));
  $('#btnFriendAdd').addEventListener('click', () => setFriendTab('add'));
  $('#btnFriendMe').addEventListener('click', () => setFriendTab('me'));
  const presetDay = () => (state.prefs.view === 'calendar' ? ui.selectedDay : null);
  $('#btnNew').addEventListener('click', () => openPanel(null, presetDay(), 'assignment'));
  $$('#kindPicker button').forEach(b => b.addEventListener('click', () => setKind(b.dataset.kind, { isNew: !ui.editingId })));
  // 새로 불러오기: 다른 기기 변경 + (연동돼 있으면) 스마트캠퍼스까지
  $('#btnSync').addEventListener('click', e => {
    loadColors();                   // 과목 · 기타 종류 설정도 함께 새로
    if (state.lms.connected || state.lms.kcu) runLmsSync(e.currentTarget, { quiet: true });
    else { pull(); loadLms(); }
  });
  $('#btnSettings').addEventListener('click', () => openSettings());
  $('#status').addEventListener('click', () => { if (state.syncError) pull(); });

  // 패널
  $('#panelClose').addEventListener('click', closePanel);
  $('#btnNotices').addEventListener('click', openNotices);
  $('#noticesClose').addEventListener('click', () => $('#noticesDialog').close());
  $('#btnCalKey').addEventListener('click', makeCalendarKey);
  $('#btnCalCopy').addEventListener('click', () => copyText($('#calUrl').value, $('#calUrl'), $('#calMsg'), $('#btnCalCopy')));
  $('#btnWidgetKey').addEventListener('click', makeWidgetKey);
  $('#btnTimerKey').addEventListener('click', makeTimerKey);
  $$('#embedView button').forEach(b => b.addEventListener('click', () => { embedView = b.dataset.view; paintEmbed(); }));
  $('#btnTimerCopy').addEventListener('click', () => copyText($('#timerUrl').value, $('#timerUrl'), $('#widgetMsg'), $('#btnTimerCopy')));
  $('#btnEmbedCopy').addEventListener('click', () => copyText($('#embedUrl').value, $('#embedUrl'), $('#widgetMsg'), $('#btnEmbedCopy')));
  $('#btnWidgetCopy').addEventListener('click', () => copyText($('#widgetUrl').value, $('#widgetUrl'), $('#widgetMsg'), $('#btnWidgetCopy')));
  try { const v = storage.get('ddayboard.iosOpacity'); if (v) $('#iosOpacity').value = v; } catch { /* 무시 */ }
  $('#iosOpacity').addEventListener('change', e => { try { storage.set('ddayboard.iosOpacity', e.target.value); } catch { /* 무시 */ } });
  try { const v = storage.get('ddayboard.iosTheme'); if (v) $('#iosTheme').value = v; } catch { /* 무시 */ }
  $('#iosTheme').addEventListener('change', e => { try { storage.set('ddayboard.iosTheme', e.target.value); } catch { /* 무시 */ } });
  $('#iosCopy').addEventListener('click', e => {
    const b = e.target.closest('button[data-kind]');
    if (b) copyIosScript(b.dataset.kind, b.dataset.name);
  });
  $('#fStarBtn').addEventListener('click', () => { $('#fStar').checked = !$('#fStar').checked; renderStarBtn(); });
  $('#fDoneBtn').addEventListener('click', () => {
    const done = !$('#fDone').checked;
    $('#fDone').checked = done;
    savePanel();
    toast(done ? '제출 완료로 표시했어요' : '완료를 취소했어요');
  });
  $('#scrim').addEventListener('click', () => { if (ui.screen && wideMq.matches && $('#panel').hidden) closeSettings(); else closePanel(); });
  $('#fStudyBtn').addEventListener('click', () => {
    const t = state.tasks.find(x => x.id === ui.editingId);
    closePanel();
    if (!t) return;
    setView('study');
    startFor(t);
  });
  $('#timerChip').addEventListener('click', () => setView('study'));
  $('#timerFab').addEventListener('click', e => { if (e.target.closest('[data-fab="open"]')) setView('study'); });
  $('#panelSave').addEventListener('click', savePanel);
  $('#panelDelete').addEventListener('click', deleteFromPanel);
  ['#fTitle', '#fLocation'].forEach(s =>
    $(s).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); savePanel(); } }));

  // 설정
  $('#colorScope').addEventListener('change', e => { colorScope = e.target.value; renderColors(); });
  $('#sdClose').addEventListener('click', () => $('#subjectDialog').close());
  $('#subjectDialog').addEventListener('close', () => { colorOpen = null; });
  $('#btnShowCode').addEventListener('click', () => {
    codeShown = !codeShown;
    $('#codeText').value = codeShown ? state.code : mask(state.code);
    $('#btnShowCode').textContent = codeShown ? '숨기기' : '보기';
  });
  $('#btnCopyCode').addEventListener('click', () => copyText(state.code, $('#codeText'), $('#copyMsg'), $('#btnCopyCode')));
  $('#meCodeShow').addEventListener('click', () => {
    const next = !meShown;
    hideMeCode();
    if (next) { meShown = true; meHideTimer = setTimeout(() => { meShown = false; paintMe(); }, 15000); }
    paintMe();
  });
  $('#meCodeCopy').addEventListener('click', () => copyPlain(state.code, '보드 코드를 복사했어요 · 다른 사람에게 보여 주지 마세요'));
  $('#meFriendCopy').addEventListener('click', () => copyPlain(studySummary().friendCode, '친구 코드를 복사했어요'));
  $('#acctRow').addEventListener('click', async e => {
    const btn = e.target.closest('[data-provider]');
    if (!btn || accountProviders === null) return;
    const provider = btn.dataset.provider, label = PROVIDERS[provider];
    if (!accountProviders.includes(provider)) { startLogin(provider, 'link').catch(() => toast('이 환경에서는 로그인을 쓸 수 없어요')); return; }
    const only = accountProviders.length === 1;
    if (await confirmDialog({ title: `${label} 연결을 해제할까요?`, message: `${only ? '보드 코드를 잃어버리면 되찾을 수 없게 돼요. ' : '다른 계정은 그대로 연결돼 있어요. '}${label} 계정 정보(이메일)는 삭제되고, 보드의 일정과 기록은 그대로예요.`, confirmText: '해제', danger: true })) {
      try { accountProviders = (await api.accountUnlink(state.code, provider))?.providers || []; paintAccount(); toast(`${label} 연결을 해제했어요`); }
      catch (err) { toast(accountError(err)); }
    }
  });
  $('#btnRecover').hidden = isEmbedded;
  $('#btnRecover').addEventListener('click', () => loginOrToast('recover', $('#btnRecover')));
  $('#aiUrlCopy').addEventListener('click', () => copyPlain($('#aiUrl').textContent, '서버 주소를 복사했어요'));
  $('#aiMuseCopy').addEventListener('click', () => copyPlain($('#aiMuseId').textContent, '클라이언트 ID를 복사했어요'));
  $('#meNick').addEventListener('click', () => { setView('friends'); setFriendTab('me'); });
  $('#themePicker').addEventListener('change', e => setPref('theme', e.target.value));

  $('#btnFeedSave').addEventListener('click', async () => {
    const url = $('#feedUrl').value.trim(), msg = $('#feedMsg');
    if (!url) { msg.className = 'msg err'; msg.textContent = '캘린더 피드 주소를 붙여 넣어 주세요'; return; }
    msg.className = 'msg'; msg.textContent = '연동하는 중…';
    try {
      await setFeed(url);
      $('#feedUrl').value = '';
      msg.textContent = '';
      await runLmsSync($('#btnFeedSave'));
    } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  });
  $('#btnLmsNow').addEventListener('click', e => runLmsSync(e.currentTarget));
  $('#btnOriginSave').addEventListener('click', saveOrigin);
  $('#originInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveOrigin(); } });
  // 학번 · 비밀번호로 연결: 서버가 한 번 로그인해서 토큰을 만들고, 비밀번호는 버림
  $('#lmsLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const idEl = $('#lmsId'), pwEl = $('#lmsPw'), msg = $('#tokenMsg'), btn = $('#btnLmsLogin');
    const id = idEl.value.trim(), pw = pwEl.value;
    if (!/^\d{6,10}$/.test(id)) { msg.className = 'msg err'; msg.textContent = '학번을 숫자로 넣어 주세요'; idEl.focus(); return; }
    if (!pw) { msg.className = 'msg err'; msg.textContent = '비밀번호를 넣어 주세요'; pwEl.focus(); return; }
    btn.disabled = true; msg.className = 'msg'; msg.textContent = '스마트캠퍼스에 로그인하는 중…';
    try {
      await lmsLogin(id, pw);
      pwEl.value = ''; tokenEditing = false; renderLms();
      msg.textContent = '연결했어요. 과제를 불러오는 중…';
      const r = await lmsSync();
      const parts = [];
      if (r.added) parts.push(`새 과제 ${r.added}개`);
      if (r.updated) parts.push(`바뀐 과제 ${r.updated}개`);
      msg.className = 'msg ok';
      msg.textContent = `연결했어요. 과제 ${r.total ?? 0}개를 확인했고${parts.length ? ` ${parts.join(', ')}를 반영했어요` : ' 바뀐 건 없어요'}.`;
    } catch (err) {
      pwEl.value = '';
      msg.className = 'msg err'; msg.textContent = errText(err);
    } finally { btn.disabled = false; }
  });
  // 숭실사이버대 연결
  $('#btnKcuOpen').addEventListener('click', () => { kcuEditing = !kcuEditing; renderLms(); if (kcuEditing) $('#kcuId').focus(); });
  $('#kcuLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const idEl = $('#kcuId'), pwEl = $('#kcuPw'), msg = $('#kcuMsg'), btn = $('#btnKcuLogin');
    const id = idEl.value.trim(), pw = pwEl.value;
    if (!id) { msg.className = 'msg err'; msg.textContent = '사이버대 아이디를 넣어 주세요'; idEl.focus(); return; }
    if (!pw) { msg.className = 'msg err'; msg.textContent = '비밀번호를 넣어 주세요'; pwEl.focus(); return; }
    btn.disabled = true; msg.className = 'msg'; msg.textContent = '숭실사이버대에 로그인하고 가져오는 중…';
    try {
      const r = await kcuConnect(id, pw);
      pwEl.value = ''; kcuEditing = false; renderLms();
      const parts = [];
      if (r.added) parts.push(`새 항목 ${r.added}개`);
      if (r.updated) parts.push(`바뀐 항목 ${r.updated}개`);
      msg.className = 'msg ok';
      msg.textContent = `사이버대를 연결했어요. ${r.total ?? 0}개를 확인했고${parts.length ? ` ${parts.join(', ')}를 반영했어요` : ' 바뀐 건 없어요'}.`;
    } catch (err) {
      pwEl.value = '';
      msg.className = 'msg err'; msg.textContent = errText(err);
    } finally { btn.disabled = false; }
  });
  confirmClick($('#btnKcuClear'), { title: '숭실사이버대 연결을 해제할까요?', message: '저장해 둔 아이디 · 비밀번호를 바로 지워요. 가져온 일정은 그대로 남아요.', confirmText: '해제' }, async () => {
    const msg = $('#kcuMsg');
    try { await kcuClear(); msg.className = 'msg'; msg.textContent = '사이버대 연결을 해제하고 저장한 아이디 · 비밀번호를 지웠어요. 가져온 일정은 남아 있어요.'; }
    catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  });
  $('#btnTokenSave').addEventListener('click', async () => {
    const input = $('#tokenInput'), msg = $('#tokenMsg'), btn = $('#btnTokenSave');
    const token = input.value.trim();
    if (!token) { msg.className = 'msg err'; msg.textContent = '스마트캠퍼스에서 만든 토큰을 붙여 넣어 주세요'; return; }
    btn.disabled = true; msg.className = 'msg'; msg.textContent = '연결하고 과제를 불러오는 중…';
    try {
      await setToken(token);
      input.value = ''; tokenEditing = false; renderLms();
      const r = await lmsSync();
      const parts = [];
      if (r.added) parts.push(`새 과제 ${r.added}개`);
      if (r.updated) parts.push(`바뀐 과제 ${r.updated}개`);
      msg.className = 'msg ok';
      msg.textContent = `연결했어요. 과제 ${r.total ?? 0}개를 확인했고${parts.length ? ` ${parts.join(', ')}를 반영했어요` : ' 바뀐 건 없어요'}.`;
    } catch (e) {
      msg.className = 'msg err'; msg.textContent = errText(e);
    } finally { btn.disabled = false; }
  });
  $('#btnTokenChange').addEventListener('click', () => { tokenEditing = !tokenEditing; renderLms(); if (tokenEditing) ($('#lmsLoginForm').hidden ? $('#tokenInput') : $('#lmsId')).focus(); });
  $('#tokenInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) $('#btnTokenSave').click(); });
  confirmClick($('#btnTokenClear'), { title: '스마트캠퍼스 연결을 해제할까요?', message: '저장해 둔 토큰을 지워요. 가져온 과제는 그대로 남아요.', confirmText: '해제' }, async () => {
    const msg = $('#tokenMsg');
    try { await setToken(null); msg.className = 'msg'; msg.textContent = '토큰을 지웠어요. 스마트캠퍼스 설정에서도 그 토큰을 삭제해 주세요.'; }
    catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  });
  confirmClick($('#btnFeedClear'), { title: '캘린더 피드를 해제할까요?', message: '이 피드로는 더 이상 과제를 가져오지 않아요. 가져온 과제는 남아요.', confirmText: '해제' }, async () => {
    try { await setFeed(null); $('#feedMsg').className = 'msg'; $('#feedMsg').textContent = '피드 연동을 해제했어요. 가져온 과제는 남아 있어요.'; }
    catch (e) { $('#feedMsg').className = 'msg err'; $('#feedMsg').textContent = errText(e); }
  });

  $('#btnImport').addEventListener('click', async () => {
    const msg = $('#importMsg');
    msg.className = 'msg'; msg.textContent = '가져오는 중…';
    try {
      const n = await importBackup($('#importText').value);
      msg.className = 'msg ok'; msg.textContent = `과제 ${n}개를 가져왔어요`;
      $('#importText').value = '';
    } catch (e) { msg.className = 'msg err'; msg.textContent = errText(e); }
  });
  $('#btnExport').addEventListener('click', () => copyText(exportBackup(), $('#importText'), $('#importMsg'), $('#btnExport')));
  confirmClick($('#btnDisconnect'), { title: '이 기기에서 연결을 해제할까요?', message: '서버의 과제는 그대로 남아요. 다시 쓰려면 보드 코드가 필요해요.', confirmText: '해제' }, () => {
    closeSettings();
    const code = state.code;
    disablePush(code).catch(() => {});   // 이 기기 알림도 함께 끔
    push.subscribed = false;
    disconnect();
  });

  // 마감 알림
  $('#pushSwitch').addEventListener('click', () => {
    if (push.subscribed) {
      pushTask('알림을 끄는 중…', async () => { await disablePush(state.code); push.subscribed = false; }, '이 기기 알림을 껐어요');
    } else {
      pushTask('알림을 켜는 중…', async () => {
        const r = await enablePush(state.code, push.leads);
        push.subscribed = true;
        if (r && Array.isArray(r.leads)) push.leads = r.leads;
      }, '알림을 켰어요. 테스트 알림으로 확인해 보세요');
    }
  });
  $('#pushLeadsRow').addEventListener('click', () => openChoice({
    anchor: $('#pushLeadsRow'), title: '알림 시점', multi: true, values: push.leads,
    options: LEAD_OPTIONS.map(([min, label]) => ({ value: min, label })),
    onPick: vals => setLeadsTo(LEAD_OPTIONS.map(([x]) => x).filter(x => vals.includes(x))),
  }));
  $('#btnPushTest').addEventListener('click', () => pushTask('보내는 중…', () => testPush(state.code), '보냈어요. 몇 초 안에 알림이 와요'));

  // 스마트캠퍼스 전체 가져오기
  $('#bookmarklet').addEventListener('click', e => {
    e.preventDefault();
    toast('이 버튼은 북마크바로 끌어다 놓은 뒤, 스마트캠퍼스 화면에서 눌러 주세요');
  });
  $('#canvasFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    const msg = $('#canvasFileMsg');
    e.target.value = '';
    if (!file) return;
    try {
      const items = parseCanvasData(await file.text());
      msg.className = 'msg'; msg.textContent = '';
      closeSettings();
      showImport(items);
    } catch (err) {
      msg.className = 'msg err';
      msg.textContent = '스마트캠퍼스에서 저장한 파일이 아니에요. 안내한 주소를 열어 저장했는지 확인해 주세요';
    }
  });
  $('#importCancel').addEventListener('click', () => { pendingImport = null; $('#importDialog').close(); });
  $('#importConfirm').addEventListener('click', confirmImport);
  let importWait = null;
  listenForCanvasData(data => { clearTimeout(importWait); handleCanvasPayload(data); }, st => {
    if (st.kind === 'progress') toast(`스마트캠퍼스: ${st.text}`, null, null, 20000);
    else {
      clearTimeout(importWait);
      toast(`스마트캠퍼스에서 읽지 못했어요 (${st.text}). 로그인한 스마트캠퍼스 화면에서 다시 눌러 주세요`, null, null, 12000);
    }
  });
  // 북마클릿으로 열린 창: 기다리는 동안 안내
  if (location.hash === '#import' && window.opener) {
    toast('스마트캠퍼스에서 과제를 불러오는 중이에요…', null, null, 30000);
    importWait = setTimeout(() => toast('스마트캠퍼스 창에서 아직 아무것도 받지 못했어요. 그 창에 오류 안내가 떴는지 확인해 주세요', null, null, 15000), 30000);
  }

  // 시간 선택 연동
  $('#fTime').addEventListener('change', () => {
    if (ui.kind === 'exam' && (ui.endAuto || !$('#fEnd').value)) autoEnd(ui.examLength || 60);
    syncEndUI();
    renderDurations();
  });
  $('#fEnd').addEventListener('change', () => {
    if (!ui.settingEnd) ui.endAuto = false;
    renderDurations();
  });

  // 단축키
  document.addEventListener('keydown', e => {
    if (!state.code) return;
    if (e.key === 'Escape' && !$('#panel').hidden) { closePanel(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!$('#panel').hidden || ui.screen) return;
    if ($('#noticesDialog').open) return;
    if (isStudying() && studyKey(e)) return;
    if (e.key === 'n' || e.key === 'N') { e.preventDefault(); openPanel(null, null, 'assignment'); }
    else if (e.key === 'e' || e.key === 'E') { e.preventDefault(); openPanel(null, null, 'exam'); }
    else if (e.key === 't' || e.key === 'T') { e.preventDefault(); openPanel(null, null, 'todo'); }
    else if (e.key === '/' && !isStudying()) { e.preventDefault(); openSearch(); }
    else if (e.key === 's' || e.key === 'S') toggleMode();
    else if (e.key === '1') setView(isStudying() ? 'today' : 'list');
    else if (e.key === '2') setView(isStudying() ? 'records' : 'calendar');
  });

  window.addEventListener('hashchange', () => { if (!openTaskFromHash()) setView(location.hash.slice(1)); });
  // 알림을 눌러 이미 열린 창으로 돌아올 때 (서비스 워커가 보냄)
  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data && e.data.type === 'open-task') { pendingTaskId = e.data.id; openTaskFromHash(); }
    if (e.data && e.data.type === 'open-view') setView(e.data.view);
    if (e.data && e.data.type === 'timer-stop') stopFromNotice();
  });
}

/* ───── 알림에서 과제 열기 (#task=<id>) ───── */
let pendingTaskId = null;
function openTaskFromHash() {
  // 알림에서 연 경우: 설정 · 공지
  if ((location.hash === '#settings' || location.hash === '#notices') && state.code) {
    const which = location.hash;
    history.replaceState(null, '', `#${curHash()}`);
    setTimeout(() => { if (which === '#settings') openSettings('lms'); else loadNotices().then(openNotices); }, 0);
    return true;
  }
  // 앱 바로가기 · 위젯 +: 새 과제 / 새 시험 (#new=2026-11-03 이면 그날 마감으로)
  const nw = location.hash.match(/^#new(-exam)?(?:=(\d{4}-\d{2}-\d{2}))?$/);
  if (nw && state.code) {
    const kind = nw[1] ? 'exam' : 'assignment';
    const day = nw[2] ? new Date(`${nw[2]}T00:00:00`) : null;
    history.replaceState(null, '', `#${curHash()}`);
    setTimeout(() => openPanel(null, day && !isNaN(day) ? day : null, kind), 0);
    return true;
  }
  // 알림의 끝내기 (앱이 닫혀 있었을 때)
  if (location.hash === '#timer-stop') {
    history.replaceState(null, '', '#study');
    setView('study');
    setTimeout(stopFromNotice, 0);
    return true;
  }
  // 캘린더 위젯에서 날짜를 두 번 누름: 그 날짜를 고른 캘린더 (#day=2026-11-03)
  const dm = location.hash.match(/^#day=(\d{4}-\d{2}-\d{2})$/);
  if (dm) {
    const d = new Date(`${dm[1]}T00:00:00`);
    if (!isNaN(d)) {
      ui.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
      ui.selectedDay = startOfDay(d);
      setView('calendar');
      renderAll();
    }
    return true;
  }
  const m = location.hash.match(/^#task=(.+)$/);
  if (m) pendingTaskId = decodeURIComponent(m[1]);
  if (!pendingTaskId) return !!m;
  const t = state.tasks.find(x => x.id === pendingTaskId);
  if (!t) return true;                      // 아직 불러오기 전이면 불러온 뒤 다시 시도
  pendingTaskId = null;
  history.replaceState(null, '', `#${curHash()}`);
  openPanel(t);
  return true;
}
subscribe(what => { if (pendingTaskId && (what === 'tasks' || what === 'board')) setTimeout(openTaskFromHash, 0); });

/* ───── 앱으로 설치 ───── */
let installEvent = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installEvent = e;
  $('#installRow').hidden = false;
});
window.addEventListener('appinstalled', () => { installEvent = null; $('#installRow').hidden = true; });
$('#btnInstall').addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice.catch(() => null);
  installEvent = null; $('#installRow').hidden = true;
});

/* ───── 시작 ───── */
bind();
// 바텀시트 뒤 어두운 곳을 끌어도 뒤 화면이 움직이지 않게
$('#scrim').addEventListener('touchmove', e => e.preventDefault(), { passive: false });
initPickers();
initScrollbar();
initUi();
applyTheme();
const hashView = location.hash.slice(1);
// 예전 버전은 공부를 view='study'로 저장했음
if (state.prefs.view === 'study') { state.prefs.view = 'list'; state.prefs.mode = 'study'; }
if (['list', 'calendar'].includes(hashView)) { state.prefs.view = hashView; state.prefs.mode = 'plan'; }
else if (hashView === 'study' || hashView === 'records') { state.prefs.mode = 'study'; state.prefs.studyView = hashView === 'records' ? 'records' : 'today'; }
initStudy({ toast, openTask: t => openPanel(t), onTimer, onFriendsPage: () => renderScreenBar() });
renderAll();
if (state.code) { pull(); loadLms(); loadColors(); if (storage.get(FB_ADMIN_LOCAL) === '1') loadFeedbackAdmin(); }
openTaskFromHash();
if (hashView === 'friends' && state.code) setView('friends');
if (/^set(=\w+)?$/.test(hashView) && state.code) setView(hashView);
finishAuthReturn();                // 로그인에서 돌아온 경우(?code=…)

setInterval(() => {
  if (!state.code) return;
  if ($('#panel').hidden) { pull(); loadColors(); }
  renderNext();                     // 남은 시간 갱신
}, SYNC_INTERVAL);
document.addEventListener('visibilitychange', () => {
  // 돌아올 때 과제와 함께 과목 색 · 줄임말 · 기타 종류도 새로 (다른 기기에서 바꾼 것)
  if (!document.hidden && state.code) { pull(); loadLms(); loadColors(); if (isStudying()) loadStudy(); }
});

// 홈 화면에 추가했을 때 오프라인에서도 열리도록
if ('serviceWorker' in navigator && !isEmbedded && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
