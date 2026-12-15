// 공통 부품: 고르기(폰은 아래에서 올라오는 시트, PC는 떠 있는 목록) · 설명 말풍선(i) · 모든 <select>를 같은 모양으로
//
// - 고르기는 한 가지 방식으로만: 선택 상자(select)도, 알림 시점 같은 여러 개 고르기도 같은 목록 부품을 씀
// - <select>는 그대로 두고(값 · change 이벤트를 쓰는 기존 코드가 그대로 동작) 겉만 같은 모양의 버튼으로 바꿔 보여 줌

import { h } from './util.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const phone = () => matchMedia('(max-width: 640px)').matches;

function icon(d, cls = '') {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.append(p);
  return s;
}
const checkIcon = () => icon('M5 10.5l3.2 3.2L15 6.8', 'ch-check');
const caretIcon = () => icon('M5.5 8l4.5 4.5L14.5 8', 'cs-caret');
const INFO_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M10 9v4.6"/><circle cx="10" cy="6.3" r=".6" fill="currentColor"/></svg>';

/* ───── 한 번에 하나만 열려 있는 층 (시트 · 목록 · 말풍선) ───── */
let current = null;
let layerAnchor = null;           // 지금 열려 있는 층을 연 버튼 (같은 버튼을 다시 누르면 닫기만)
export function closeLayer() { if (current) current(); }

function onEsc(e, close) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

/* ───── 시트 / 목록 ─────
   options: [{ value, label, disabled }]
   한 개 고르기: onPick(value) 뒤에 닫힘 · 여러 개 고르기(multi): 누를 때마다 onPick(values), 완료로 닫음 */
export function openChoice({ anchor, title = '', options, value, values = [], multi = false, sheet, onPick }) {
  const reopen = current && layerAnchor === anchor;
  closeLayer();
  if (reopen) return () => {};
  let selected = new Set(multi ? values : [value]);
  const list = h('div', { class: 'ch-list', role: 'listbox', 'aria-multiselectable': multi ? 'true' : 'false' });
  let close = () => {};
  const paint = () => list.replaceChildren(...options.map(o => {
    const on = selected.has(o.value);
    return h('button', {
      type: 'button', class: `ch-opt${on ? ' on' : ''}`, role: 'option', 'aria-selected': on ? 'true' : 'false', disabled: o.disabled,
      onclick: () => {
        if (multi) {
          const next = new Set(selected);
          if (on) next.delete(o.value); else next.add(o.value);
          if (onPick([...next]) !== false) selected = next;     // false를 돌려주면 거절(되돌림)
          paint();
        }
        else { onPick(o.value); close(); }
      },
    }, h('span', { class: 'ch-label' }, o.label), on ? checkIcon() : null);
  }));
  paint();

  const isSheet = !!(sheet ?? multi) && phone();     // 폰에서 여러 개 고르기만 시트, 나머지는 버튼 바로 아래 드롭다운
  const root = h('div', { class: isSheet ? 'sheet-root' : 'menu-root' });
  let panel;
  if (isSheet) {
    const done = multi ? h('button', { type: 'button', class: 'btn primary sheet-done', onclick: () => close() }, '완료') : null;
    panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title || '고르기' },
      h('i', { class: 'sheet-grab', 'aria-hidden': 'true' }),
      title ? h('h3', { class: 'sheet-title' }, title) : null,
      list, done);
    root.append(h('div', { class: 'sheet-scrim', onclick: () => close() }), panel);
    document.documentElement.classList.add('sheet-open');
  } else {
    panel = h('div', { class: 'menu', role: 'dialog', 'aria-label': title || '고르기' }, list);
    root.append(panel);
  }
  document.body.append(root);

  if (!isSheet && anchor) {
    const r = anchor.getBoundingClientRect();
    panel.style.minWidth = `${Math.max(r.width, 160)}px`;
    panel.style.maxWidth = `${innerWidth - 24}px`;
    const mh = panel.offsetHeight, mw = panel.offsetWidth;
    const bar = document.getElementById('tabbar');
    const reserve = bar && getComputedStyle(bar).display !== 'none' ? bar.offsetHeight + 8 : 0;
    const below = innerHeight - r.bottom - 12 - reserve, above = r.top - 12;
    const up = mh > below && above > below;                       // 아래 자리가 모자라면 위로
    panel.style.maxHeight = `${Math.max(120, Math.min(mh, up ? above : below) - 6)}px`;
    panel.style.top = up ? `${Math.max(12, r.top - Math.min(mh, above) - 6)}px` : `${r.bottom + 6}px`;
    // 버튼 왼쪽에 맞추되, 화면 오른쪽을 넘으면 버튼 오른쪽 끝에 맞춤
    let left = r.left;
    if (left + mw > innerWidth - 12) left = r.right - mw;
    panel.style.left = `${Math.min(Math.max(12, left), innerWidth - mw - 12)}px`;
    panel.style.transformOrigin = `${up ? 'bottom' : 'top'} left`;
  }

  const away = e => { if (!isSheet && !panel.contains(e.target) && !(anchor && anchor.contains(e.target))) close(); };
  const esc = e => onEsc(e, close);
  const dismiss = () => close();
  setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
  document.addEventListener('keydown', esc, true);
  if (!isSheet) { addEventListener('resize', dismiss); addEventListener('scroll', dismiss, true); }
  const mark = anchor && anchor.setAttribute ? anchor : null;
  if (mark) mark.setAttribute('aria-expanded', 'true');

  close = () => {
    if (current !== close) return;
    current = null; layerAnchor = null;
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc, true);
    removeEventListener('resize', dismiss); removeEventListener('scroll', dismiss, true);
    document.documentElement.classList.remove('sheet-open');
    if (mark) mark.setAttribute('aria-expanded', 'false');
    root.remove();
  };
  current = close; layerAnchor = anchor;
  const first = list.querySelector('.ch-opt.on') || list.querySelector('.ch-opt');
  if (first && isSheet) first.scrollIntoView({ block: 'nearest' });
  return close;
}

/* ───── 확인 창: 되돌릴 수 없는 일 앞에서 한 번 묻기 (예: 연결 해제, 주소 새로 만들기) ───── */
export function confirmDialog({ title, message = '', confirmText = '확인', cancelText = '취소', danger = false }) {
  closeLayer();
  return new Promise(resolve => {
    let done = false;
    const dismiss = () => finish(false);
    const finish = v => {
      if (done) return;
      done = true;
      if (current === dismiss) { current = null; layerAnchor = null; }
      document.removeEventListener('keydown', esc, true);
      root.remove();
      resolve(v);
    };
    const esc = e => onEsc(e, dismiss);
    const cancel = h('button', { type: 'button', class: 'btn', onclick: dismiss }, cancelText);
    const ok = h('button', { type: 'button', class: `btn ${danger ? 'danger-fill' : 'primary'}`, onclick: () => finish(true) }, confirmText);
    const root = h('div', { class: 'dlg-root' },
      h('div', { class: 'dlg-scrim', onclick: dismiss }),
      h('div', { class: 'dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
        h('h3', null, title),
        message ? h('p', null, message) : null,
        h('div', { class: 'dlg-actions' }, cancel, ok)));
    document.body.append(root);
    document.addEventListener('keydown', esc, true);
    current = dismiss; layerAnchor = null;
    cancel.focus();
  });
}

/* ───── 설명 말풍선 (i 버튼): 누르면 그 자리에 떠서 보이고, 다른 곳을 누르면 닫힘 ───── */
let tipFor = null;
export function showTip(btn, text) {
  if (current && tipFor === btn) { closeLayer(); return; }
  closeLayer();
  const tip = h('div', { class: 'tip', role: 'tooltip' }, text);
  document.body.append(tip);
  tipFor = btn;
  const r = btn.getBoundingClientRect();
  const w = Math.min(280, innerWidth - 24);
  tip.style.width = `${w}px`;
  const left = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), innerWidth - w - 12);
  let top = r.bottom + 10, below = true;
  if (top + tip.offsetHeight > innerHeight - 12) { top = r.top - tip.offsetHeight - 10; below = false; }
  tip.style.left = `${left}px`; tip.style.top = `${Math.max(12, top)}px`;
  tip.style.setProperty('--ax', `${Math.min(Math.max(16, r.left + r.width / 2 - left), w - 16)}px`);
  tip.classList.add(below ? 'below' : 'above');
  btn.setAttribute('aria-expanded', 'true');
  const away = e => { if (!tip.contains(e.target) && !btn.contains(e.target)) close(); };
  const esc = e => onEsc(e, close);
  const dismiss = () => close();
  setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
  document.addEventListener('keydown', esc, true);
  addEventListener('resize', dismiss); addEventListener('scroll', dismiss, true);
  function close() {
    if (current !== close) return;
    current = null; tipFor = null;
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc, true);
    removeEventListener('resize', dismiss); removeEventListener('scroll', dismiss, true);
    btn.setAttribute('aria-expanded', 'false');
    tip.remove();
  }
  current = close;
}

/* ───── <select> → 같은 모양의 버튼 + 고르기 ───── */
const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

function enhanceSelect(sel) {
  if (sel.dataset.cs) return;
  sel.dataset.cs = '1';
  const label = h('span', { class: 'cs-label' });
  const btn = h('button', { type: 'button', class: 'cs-btn', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, label, caretIcon());
  sel.after(btn);
  // 원래 select는 값만 담당 (보이지 않게, 키보드 · 보조기기는 버튼이 맡음)
  sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  sel.style.cssText += ';position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';

  const sync = () => {
    const o = sel.options[sel.selectedIndex];
    label.textContent = o ? (sel.dataset.prefix || '') + o.textContent : '';
    btn.className = `cs-btn ${[...sel.classList].join(' ')}`.trim();
    btn.disabled = sel.disabled;
    btn.hidden = sel.hidden;
    const name = sel.getAttribute('aria-label');
    if (name) btn.setAttribute('aria-label', `${name}: ${label.textContent}`);
  };
  sync();
  // 코드가 select.value = … 로 바꿔도 겉이 따라가게
  Object.defineProperty(sel, 'value', { configurable: true, get() { return valueDesc.get.call(this); }, set(v) { valueDesc.set.call(this, v); sync(); } });
  sel.addEventListener('change', sync);
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'class', 'selected'] });

  btn.addEventListener('click', () => {
    openChoice({
      anchor: btn,
      title: sel.getAttribute('aria-label') || sel.closest('label')?.textContent.trim() || '',
      options: [...sel.options].map(o => ({ value: o.value, label: o.textContent, disabled: o.disabled })),
      value: sel.value,
      onPick: v => { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); },
    });
  });
}

/* ───── 시작 ───── */
export function initUi() {
  const scan = root => {
    if (root.nodeType !== 1) return;
    if (root.matches('select')) enhanceSelect(root);
    root.querySelectorAll?.('select').forEach(enhanceSelect);
    if (root.matches('.info-btn')) prepInfo(root);
    root.querySelectorAll?.('.info-btn').forEach(prepInfo);
  };
  scan(document.body);
  new MutationObserver(list => { for (const m of list) m.addedNodes.forEach(scan); }).observe(document.body, { childList: true, subtree: true });
}

function prepInfo(b) {
  if (b.dataset.tip) return;
  b.dataset.tip = '1';
  b.innerHTML = INFO_SVG;
  b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false');
  b.addEventListener('click', e => {
    e.preventDefault(); e.stopPropagation();
    const src = document.getElementById(b.getAttribute('aria-controls'));
    if (src) showTip(b, src.textContent.trim());
  });
}
