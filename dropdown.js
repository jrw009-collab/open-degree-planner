/**
 * Custom dropdowns that replace the browser's native <select> menus.
 *
 * The real <select> stays in the page (hidden) and is still the source of truth: code keeps reading and
 * setting select.value, and the dropdown follows. Picking an item sets the value and fires "change".
 * Long lists get a search box. Keyboard: Enter/Space/Down opens; Up/Down moves; Enter picks; Esc closes;
 * typing filters (searchable lists) or jumps to the first match (short lists).
 */
const SEARCH_AT = 12; // lists with more options than this get a search box

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let seq = 0;
let openDd = null;

export function enhanceSelect(sel) {
  if (sel._dd) { sel._dd.refresh(); return sel._dd; }
  const id = `dd${++seq}`;
  const wrap = document.createElement('div');
  wrap.className = 'dd';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dd-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  const label = sel.id && document.querySelector(`label[for="${sel.id}"]`);
  if (sel.getAttribute('aria-label')) btn.setAttribute('aria-label', sel.getAttribute('aria-label'));
  btn.innerHTML = '<span class="dd-val"></span><svg class="dd-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const pop = document.createElement('div');
  pop.className = 'dd-pop';
  pop.hidden = true;
  const search = document.createElement('input');
  search.type = 'text';
  search.className = 'dd-search';
  search.placeholder = 'Search…';
  search.setAttribute('aria-controls', id);
  const list = document.createElement('ul');
  list.className = 'dd-list';
  list.id = id;
  list.setAttribute('role', 'listbox');
  list.tabIndex = -1;
  pop.append(search, list);
  sel.after(wrap);
  wrap.append(btn, pop, sel); // button first, so a surrounding <label> names it
  sel.classList.add('dd-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  if (label) label.htmlFor = '';

  let active = -1;
  let items = [];

  const options = () => [...sel.options].map((o, i) => ({ i, value: o.value, text: o.textContent, group: o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : '', disabled: o.disabled }));
  const searchable = () => sel.options.length > SEARCH_AT;

  function refresh() {
    const o = sel.options[sel.selectedIndex];
    btn.querySelector('.dd-val').textContent = o ? o.textContent : '';
    btn.title = o ? o.textContent : '';
    btn.disabled = sel.disabled;
    if (!pop.hidden) draw();
  }

  function draw() {
    const q = search.value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    items = options().filter((o) => !words.length || words.every((w) => `${o.text} ${o.group}`.toLowerCase().includes(w)));
    let lastGroup = null;
    let html = '';
    items.forEach((o, k) => {
      if (o.group !== lastGroup && o.group) html += `<li class="dd-group" role="presentation">${esc(o.group)}</li>`;
      lastGroup = o.group;
      const selected = o.i === sel.selectedIndex;
      html += `<li role="option" id="${id}-${k}" data-k="${k}" class="dd-opt${selected ? ' sel' : ''}${o.disabled ? ' dis' : ''}" aria-selected="${selected}">${esc(o.text)}</li>`;
    });
    list.innerHTML = html || '<li class="dd-empty" role="presentation">No matches</li>';
    if (active >= items.length) active = items.length - 1;
    mark();
  }

  function mark() {
    list.querySelectorAll('.dd-opt').forEach((li) => li.classList.toggle('act', +li.dataset.k === active));
    const li = list.querySelector(`[data-k="${active}"]`);
    if (li) { li.scrollIntoView({ block: 'nearest' }); (searchable() ? search : list).setAttribute('aria-activedescendant', li.id); }
  }

  function open() {
    if (openDd && openDd !== api) openDd.close();
    openDd = api;
    search.value = '';
    search.hidden = !searchable();
    pop.hidden = false;
    wrap.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    draw();
    active = Math.max(0, items.findIndex((o) => o.i === sel.selectedIndex));
    mark();
    // open upward if there isn't room below
    const r = btn.getBoundingClientRect();
    wrap.classList.toggle('up', window.innerHeight - r.bottom < 300 && r.top > window.innerHeight - r.bottom);
    (searchable() ? search : list).focus();
  }

  function close(refocus) {
    if (pop.hidden) return;
    pop.hidden = true;
    wrap.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    if (openDd === api) openDd = null;
    if (refocus) btn.focus();
  }

  function choose(k) {
    const o = items[k];
    if (!o || o.disabled) return;
    const changed = sel.selectedIndex !== o.i;
    sel.selectedIndex = o.i;
    refresh();
    close(true);
    if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function keys(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); mark(); }
    else if (e.key === 'Home' && !searchable()) { e.preventDefault(); active = 0; mark(); }
    else if (e.key === 'End' && !searchable()) { e.preventDefault(); active = items.length - 1; mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'Tab') close(false);
    else if (!searchable() && e.key.length === 1) {
      const k = items.findIndex((o) => o.text.toLowerCase().startsWith(e.key.toLowerCase()));
      if (k >= 0) { active = k; mark(); }
    }
  }

  btn.addEventListener('click', () => (pop.hidden ? open() : close(true)));
  btn.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
  });
  search.addEventListener('input', () => { active = 0; draw(); });
  search.addEventListener('keydown', keys);
  list.addEventListener('keydown', keys);
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the search box
  // inside a <label>, a click on the menu would 'activate' the label and re-open it: cancel that
  pop.addEventListener('click', (e) => e.preventDefault());
  list.addEventListener('click', (e) => { const li = e.target.closest('.dd-opt'); if (li) choose(+li.dataset.k); });
  list.addEventListener('mousemove', (e) => { const li = e.target.closest('.dd-opt'); if (li && +li.dataset.k !== active) { active = +li.dataset.k; mark(); } });

  // follow the real <select>: options rebuilt, value set from code, or a change event from elsewhere
  new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  sel.addEventListener('change', refresh);
  const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const protoIdx = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  Object.defineProperty(sel, 'value', { get() { return proto.get.call(this); }, set(v) { proto.set.call(this, v); refresh(); }, configurable: true });
  Object.defineProperty(sel, 'selectedIndex', { get() { return protoIdx.get.call(this); }, set(v) { protoIdx.set.call(this, v); refresh(); }, configurable: true });

  const api = { refresh, open, close, el: wrap };
  sel._dd = api;
  refresh();
  return api;
}

/** Turn every <select> under root into a custom dropdown (safe to call again on new content). */
export function enhanceAll(root = document) {
  root.querySelectorAll('select:not(.dd-native)').forEach(enhanceSelect);
}

document.addEventListener('mousedown', (e) => {
  if (openDd && !openDd.el.contains(e.target)) openDd.close(false);
});
window.addEventListener('resize', () => openDd && openDd.close(false));
