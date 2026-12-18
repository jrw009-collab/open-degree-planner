// Next-quarter planning: classes offered next term (pasted from the TSS Schedule of Classes, or typed in),
// and a Monday-Friday weekly grid built from the sections the student picks.
//
// Nothing here talks to TSS. The university asks that its Schedule of Classes not be scraped, so the student
// pastes what TSS shows them, one class at a time, exactly like the Academic History paste.

const KEY_OFFER = 'planner.offerings';
const KEY_PICK = 'planner.schedule';
const DAYS = ['M', 'Tu', 'W', 'Th', 'F'];
const DAY_NAMES = { M: 'Mon', Tu: 'Tue', W: 'Wed', Th: 'Thu', F: 'Fri' };
const TYPES = { LE: 'Lecture', DI: 'Discussion', LA: 'Lab', SE: 'Seminar', ST: 'Studio', FI: 'Final', MI: 'Midterm', IN: 'Independent', TU: 'Tutorial', CL: 'Clinical', FW: 'Fieldwork', PR: 'Practicum', OT: 'Other' };
const TYPE_WORDS = { lecture: 'LE', discussion: 'DI', laboratory: 'LA', lab: 'LA', seminar: 'SE', studio: 'ST', final: 'FI', 'final exam': 'FI', midterm: 'MI', tutorial: 'TU', independent: 'IN', 'independent study': 'IN', fieldwork: 'FW', practicum: 'PR' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (id) => document.getElementById(id);

let offer = load(KEY_OFFER, { term: 'Winter 2027', courses: {} });
let picks = load(KEY_PICK, {});
let onChange = () => {};
let gradeLookup = () => null;

function load(key, dflt) {
  try { return JSON.parse(localStorage.getItem(key)) || dflt; } catch { return dflt; }
}
function save() {
  localStorage.setItem(KEY_OFFER, JSON.stringify(offer));
  localStorage.setItem(KEY_PICK, JSON.stringify(picks));
}

/* ------------------------------------------------------------------ parsing */

export const normCode = (s) => s.toUpperCase().replace(/[\s-]+/g, ' ').replace(/^([A-Z]+) 0*(\d)/, '$1 $2').trim();

/** "MWF" / "TuTh" / "M W F" / "Mon, Wed" / "TTh" -> ['M','W','F'] */
export function parseDays(s) {
  const t = s.replace(/\b(Mon|Tue|Wed|Thu|Fri)\w*\b/gi, (m) => ({ mon: 'M', tue: 'Tu', wed: 'W', thu: 'Th', fri: 'F' }[m.slice(0, 3).toLowerCase()]))
    .replace(/[\s,/]+/g, '');
  const out = [];
  let i = 0;
  while (i < t.length) {
    const two = t.slice(i, i + 2);
    if (two === 'Tu' || two === 'Th') { out.push(two); i += 2; continue; }
    if (two === 'TT') { out.push('Tu'); i += 1; continue; } // "TTh"
    const c = t[i];
    if (c === 'M' || c === 'W' || c === 'F') out.push(c);
    else if (c === 'T') out.push('Tu');
    else if (c === 'R') out.push('Th');
    else return [];
    i += 1;
  }
  return DAYS.filter((d) => out.includes(d));
}

/** "10:00am" / "10:00 AM" / "14:30" / "10a" -> minutes after midnight */
export function parseTime(s, hintPm) {
  const m = String(s).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?$/i);
  if (!m) return NaN;
  let h = +m[1];
  const min = +(m[2] || 0);
  const ap = m[3] ? m[3].toLowerCase() : hintPm;
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return h * 60 + min;
}

const TIME_RANGE = /(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m?\.?)?)\s*(?:-|–|—|to)\s*(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m?\.?)?)/i;
const DAY_TOKEN = /\b((?:M|Tu|W|Th|F|T|R|Mon|Tue|Wed|Thu|Fri)(?:[\s,/]*(?:M|Tu|W|Th|F|T|R|Mon|Tue|Wed|Thu|Fri))*)\b/;

/**
 * Read sections out of text copied from TSS (Schedule of Classes or My Courses). TSS lays a class out one
 * field per line: the course ("POLI-111B"), each component ("POLI-111B-LE (001-000)"), the meeting day
 * ("Thursday 09/24/2026" or "Tuesday, Thursday"), the time ("09:00 AM - 10:20 AM"), then "Instructor" and a name.
 * One-line layouts ("LE A00 TuTh 9:30a-10:50a Lastname, First") are read too.
 */
export function parseOfferings(text) {
  const raw = text.replace(/\r/g, '').split('\n')
    .map((l) => l.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[*\-•]\s+/, ''))
    .filter((l) => l.trim());
  const lines = raw.map((l) => l.replace(/\s+/g, ' ').trim());
  const cols = raw.map((l) => l.split('\t').map((c) => c.trim()));
  const courses = {};
  let code = null;
  let comp = { type: '', sec: '' };
  let pendingDays = [];
  let lastTitle = '';
  let compSecs = []; // sections of the current component, for an instructor listed after the times
  const compRe = /^([A-Z]{2,5})[ -]0*(\d{1,3}[A-Z]{0,3})[ -](LE|DI|LA|SE|ST|FI|MI|TU|IN|FW|PR|OT|CL)\b\s*(?:\(?\s*([A-Z]?\d{2,3})[^)]*\)?)?/;
  const courseRe = /^([A-Z]{2,5})[ -]0*(\d{1,3}[A-Z]{0,3})(?![A-Za-z0-9])\s*[:.\-–]?\s*(.*)$/;
  const dayLine = /^((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?:[\s,/&]+(?:and\s+)?(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*)*)\b/i;
  const ensure = (c, title) => (courses[c] = courses[c] || { title: title || '', sections: [] });
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = line.match(compRe))) {
      code = normCode(`${m[1]} ${m[2]}`);
      ensure(code, lastTitle);
      comp = { type: m[3], sec: m[4] || '' };
      compSecs = [];
      pendingDays = [];
      const rest = line.slice(m[0].length);
      if (!TIME_RANGE.test(rest)) continue;
    } else if ((m = line.match(courseRe)) && !TIME_RANGE.test(line)) {
      const c = normCode(`${m[1]} ${m[2]}`);
      if (c !== code) { code = c; comp = { type: '', sec: '' }; compSecs = []; }
      const t = (/^\(/.test(m[3] || '') ? '' : (m[3] || '').trim()) || ((lines[i - 1] === 'Course' && lines[i - 2]) || lastTitle);
      ensure(code, t);
      if (t && !courses[code].title) courses[code].title = t;
      continue;
    }
    if (/^\d{3}-\d{3}$/.test(line) && code) { comp = { type: '', sec: line }; compSecs = []; continue; }
    if (/^Instructor/i.test(line)) {
      const name = line.replace(/^Instructors?:?\s*/i, '') || lines[i + 1] || '';
      if (name && !/^(Credit|Location|Delivery|Event|Modality)/i.test(name)) compSecs.forEach((s) => { if (!s.instructor) s.instructor = name.split(/;|\band\b/)[0].trim(); });
      continue;
    }
    const dl = line.match(dayLine);
    if (dl && !TIME_RANGE.test(line)) { pendingDays = parseDays(dl[1]); continue; }
    if (!code) { lastTitle = line.length < 80 && !/:/.test(line) ? line : lastTitle; continue; }
    const tr = line.match(TIME_RANGE);
    if (!tr) { if (!/^(Course|Credits|Status|Viewing|Grading|Academic|Event|Mandatory|Modality|Meeting|Location|Delivery|More)/i.test(line) && line.length < 80) lastTitle = line; continue; }
    // the type and section can also be on the meeting line itself
    const tw = line.toLowerCase().match(/\b(lecture|discussion|laboratory|lab|seminar|studio|final exam|final|midterm|tutorial)\b/);
    const tc = line.match(/^(LE|DI|LA|SE|ST|FI|MI|TU)\b/);
    let type = comp.type || (tw ? TYPE_WORDS[tw[1]] : tc ? tc[1] : 'LE');
    if (tw || tc) type = tw ? TYPE_WORDS[tw[1]] : tc[1];
    const sm = line.match(/\b([A-Z]\d{2})\b/);
    const num = comp.sec || (sm ? sm[1] : '');
    const before = line.slice(0, tr.index);
    let days = (before.match(new RegExp(DAY_TOKEN.source, 'g')) || []).map(parseDays).filter((d) => d.length).pop() || [];
    if (!days.length) days = pendingDays;
    if (!days.length) continue;
    const pmEnd = /p/i.test(tr[2]) ? 'p' : /a/i.test(tr[2]) ? 'a' : undefined;
    const end = parseTime(tr[2], pmEnd);
    let start = parseTime(tr[1], /[ap]/i.test(tr[1]) ? undefined : pmEnd);
    if (start > end) start -= 12 * 60;
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const after = line.slice(tr.index + tr[0].length).trim();
    const inst = after.match(/([A-Z][A-Za-z'’\-]+, [A-Z][A-Za-z.'’\- ]+)$/);
    // TSS Schedule of Classes rows are tab-separated: "Lecture  M, W 11:00 AM - 11:50 AM In Person @ Room | Instructor | Campus | Status".
    // A lecture's instructor sits on its final-exam row just below it.
    const afterTime = (cs) => { const k = cs.findIndex((c) => TIME_RANGE.test(c)); return k >= 0 && cs[k + 1] ? cs[k + 1] : ''; };
    let tabInst = afterTime(cols[i]);
    if (!tabInst && /^Final|^Midterm/i.test(lines[i + 1] || '')) tabInst = afterTime(cols[i + 1]);
    const at = (cols[i].find((c) => TIME_RANGE.test(c)) || line).match(/@\s*(.+?)$/);
    const sec = { type, num, days, start, end, instructor: tabInst || (inst ? inst[1] : ''), where: at ? at[1].slice(0, 40) : '', partialDays: !!pendingDays.length && /\d{2}\/\d{2}\/\d{4}/.test(lines[i - 1] || '') };
    // location is usually the line after "Location / Room"
    if (!sec.where) for (let k = i + 1; k < Math.min(lines.length, i + 6); k++) if (/^Location/i.test(lines[k]) && lines[k + 1]) { sec.where = lines[k + 1].replace(/^UC San Diego\s*/, '').slice(0, 40); break; }
    sec.key = `${type}${num}-${days.join('')}-${start}`;
    ensure(code);
    if (!courses[code].sections.some((x) => x.key === sec.key)) { courses[code].sections.push(sec); compSecs.push(sec); }
    pendingDays = [];
  }
  for (const c of Object.keys(courses)) if (!courses[c].sections.length) delete courses[c];
  return courses;
}

/* ------------------------------------------------------------------ queries used by the rankings */

const lastFirst = (name) => {
  const n = String(name || '').toLowerCase().replace(/[^a-z, ]/g, '');
  if (n.includes(',')) { const [last, first] = n.split(',').map((x) => x.trim()); return [last, (first || '')[0] || '']; }
  const parts = n.split(' ').filter(Boolean);
  return [parts.pop() || '', (parts[0] || '')[0] || ''];
};

export function offeredTerm() { return offer.term; }
export function isOffered(code) { return !!offer.courses[code]; }
export function hasOfferings() { return Object.keys(offer.courses).length > 0; }
/** Is this professor (as written in the grade data, "Last, First") teaching this class next term? */
export function teaches(code, prof) {
  const c = offer.courses[code];
  if (!c) return false;
  const [l, f] = lastFirst(prof);
  return c.sections.some((s) => { const [l2, f2] = lastFirst(s.instructor); return l2 && l2 === l && (!f || !f2 || f === f2); });
}

/* ------------------------------------------------------------------ UI */

const fmt = (m) => { const h = Math.floor(m / 60); const mm = String(m % 60).padStart(2, '0'); return `${((h + 11) % 12) + 1}:${mm}${h < 12 ? 'a' : 'p'}`; };

function chosenSections() {
  const out = [];
  for (const [code, keys] of Object.entries(picks)) {
    const c = offer.courses[code];
    if (!c) continue;
    for (const k of keys) { const s = c.sections.find((x) => x.key === k); if (s) out.push({ code, ...s }); }
  }
  return out;
}

function conflicts(list) {
  const bad = new Set();
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i]; const b = list[j];
    if (a.type === 'FI' || b.type === 'FI') continue;
    if (a.days.some((d) => b.days.includes(d)) && a.start < b.end && b.start < a.end) { bad.add(a.key + a.code); bad.add(b.key + b.code); }
  }
  return bad;
}

function gridHTML() {
  const list = chosenSections().filter((s) => s.type !== 'FI' && s.type !== 'MI');
  if (!list.length) return '<p class="empty">Pick sections above and they show up here.</p>';
  const lo = Math.min(8 * 60, ...list.map((s) => Math.floor(s.start / 60) * 60));
  const hi = Math.max(18 * 60, ...list.map((s) => Math.ceil(s.end / 60) * 60));
  const px = 0.9; // pixels per minute
  const bad = conflicts(list);
  const hours = [];
  for (let m = lo; m <= hi; m += 60) hours.push(`<div class="hr" style="top:${(m - lo) * px}px"><span>${fmt(m)}</span></div>`);
  const cols = DAYS.map((d) => {
    const blocks = list.filter((s) => s.days.includes(d)).map((s) => {
      const g = gradeLookup(s.code, s.instructor);
      return `<div class="blk${bad.has(s.key + s.code) ? ' clash' : ''} t-${esc(s.type)}" style="top:${(s.start - lo) * px}px;height:${Math.max(18, (s.end - s.start) * px)}px"
        title="${esc(`${s.code} ${TYPES[s.type] || s.type} ${s.num} · ${fmt(s.start)}-${fmt(s.end)} · ${s.instructor || 'Staff'}${s.where ? ' · ' + s.where : ''}`)}">
        <b>${esc(s.code)}</b> ${esc(s.type)}${s.num ? ' ' + esc(s.num) : ''}<br>${fmt(s.start)}–${fmt(s.end)}${g ? `<br>${esc(s.instructor.split(',')[0])} · ${g.toFixed(2)}` : ''}</div>`;
    }).join('');
    return `<div class="day"><div class="dh">${DAY_NAMES[d]}</div><div class="dcol" style="height:${(hi - lo) * px}px">${blocks}</div></div>`;
  }).join('');
  const clashNote = bad.size ? '<p class="error">Two of your picks overlap (shown in red). Pick a different section for one of them.</p>' : '';
  const units = Object.keys(picks).filter((c) => offer.courses[c] && picks[c].length).length;
  return `${clashNote}<div class="week"><div class="hours" style="height:${(hi - lo) * px}px">${hours.join('')}</div>${cols}</div>
    <p class="hint">${units} class${units === 1 ? '' : 'es'} on your schedule. Finals and midterms aren't drawn on the grid.</p>`;
}

function courseHTML(code, c) {
  const byType = {};
  c.sections.forEach((s) => (byType[s.type] = byType[s.type] || []).push(s));
  const mine = picks[code] || [];
  // TSS numbers sections "001-000" (lecture) and "001-003" (its discussion): only show discussions that go with the picked lecture
  const grp = (s) => (/^\d{3}-\d{3}$/.test(s.num) ? s.num.slice(0, 3) : '');
  const lec = c.sections.find((s) => s.type === 'LE' && mine.includes(s.key));
  const groups = Object.entries(byType).map(([type, secs]) => {
    const exam = type === 'FI' || type === 'MI';
    if (lec && type !== 'LE' && grp(lec)) secs = secs.filter((s) => !grp(s) || grp(s) === grp(lec));
    const rows = secs.map((s) => {
      const g = gradeLookup(code, s.instructor);
      const input = exam ? '' : `<input type="radio" name="pick-${esc(code)}-${esc(type)}" value="${esc(s.key)}" ${mine.includes(s.key) ? 'checked' : ''}>`;
      const dayTxt = s.partialDays
        ? `<input class="days" data-key="${esc(s.key)}" value="${esc(s.days.join(''))}" size="6" title="TSS only showed the first meeting date. Type every day it meets, like TuTh or MWF."> ${fmt(s.start)}–${fmt(s.end)}`
        : `${s.days.map((d) => DAY_NAMES[d]).join(' ')} ${fmt(s.start)}–${fmt(s.end)}`;
      return `<label class="sec">${input}<span>${esc(TYPES[type] || type)} ${esc(s.num)}</span><span>${dayTxt}</span>
        <span>${esc(s.instructor || 'Staff')}${g ? ` <em class="gtag">avg ${g.toFixed(2)}</em>` : ''}</span><span class="where">${esc(s.where || '')}</span></label>`;
    }).join('');
    return `<div class="secgroup"><div class="sgh">${esc(TYPES[type] || type)}${exam ? '' : ' (pick one)'}</div>${rows}</div>`;
  }).join('');
  const partial = c.sections.some((x) => x.partialDays)
    ? '<p class="note">TSS only showed the first meeting date for this class. Check "More..." in TSS for the full pattern and fix the days in the box (e.g. TuTh).</p>' : '';
  return `<div class="offer" data-code="${esc(code)}"><div class="oh"><b>${esc(code)}</b> ${esc(c.title || '')}
    <button class="link" data-remove="${esc(code)}">Remove</button></div>${partial}${groups}</div>`;
}

export function renderSchedule() {
  const box = $('schedBody');
  if (!box) return;
  $('schedTerm').value = offer.term;
  const codes = Object.keys(offer.courses).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  box.innerHTML = (codes.length ? codes.map((c) => courseHTML(c, offer.courses[c])).join('') : '')
    + `<h3>Your week</h3>${gridHTML()}`;
  box.querySelectorAll('input[type=radio]').forEach((r) => r.addEventListener('change', () => {
    const code = r.closest('.offer').dataset.code;
    const c = offer.courses[code];
    const type = c.sections.find((s) => s.key === r.value).type;
    picks[code] = (picks[code] || []).filter((k) => (c.sections.find((s) => s.key === k) || {}).type !== type).concat(r.value);
    if (type === 'LE') { // keep discussions/labs in the same package as the new lecture
      const g = (c.sections.find((s) => s.key === r.value).num.match(/^(\d{3})-\d{3}$/) || [])[1];
      if (g) {
        picks[code] = picks[code].filter((k) => { const s = c.sections.find((x) => x.key === k); return s.type === 'LE' || !/^\d{3}-/.test(s.num) || s.num.startsWith(g); });
        for (const t of new Set(c.sections.filter((s) => s.type !== 'LE').map((s) => s.type))) {
          if (!picks[code].some((k) => c.sections.find((x) => x.key === k).type === t)) {
            const first = c.sections.find((s) => s.type === t && s.num.startsWith(g));
            if (first) picks[code].push(first.key);
          }
        }
      }
    }
    save();
    renderSchedule();
  }));
  box.querySelectorAll('input.days').forEach((inp) => inp.addEventListener('change', () => {
    const code = inp.closest('.offer').dataset.code;
    const sec = offer.courses[code].sections.find((x) => x.key === inp.dataset.key);
    const d = parseDays(inp.value);
    if (sec && d.length) { sec.days = d; sec.partialDays = false; save(); renderSchedule(); }
  }));
  box.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
    delete offer.courses[b.dataset.remove];
    delete picks[b.dataset.remove];
    save();
    renderSchedule();
    onChange();
  }));
}

function addCourses(found) {
  for (const [code, c] of Object.entries(found)) {
    offer.courses[code] = c;
    // pick the first section of each type so the class shows on the grid right away
    const types = [...new Set(c.sections.map((s) => s.type))].filter((t) => t !== 'FI' && t !== 'MI');
    const keep = (picks[code] || []).filter((k) => c.sections.some((s) => s.key === k));
    const lecG = (keep.map((k) => c.sections.find((s) => s.key === k)).find((s) => s.type === 'LE') || c.sections.find((s) => s.type === 'LE') || {}).num || '';
    const g = (lecG.match(/^(\d{3})-\d{3}$/) || [])[1];
    picks[code] = types.map((t) => keep.find((k) => c.sections.find((s) => s.key === k).type === t)
      || (c.sections.find((s) => s.type === t && (!g || t === 'LE' || s.num.startsWith(g))) || c.sections.find((s) => s.type === t)).key);
  }
  save();
  renderSchedule();
  onChange();
}

export function initSchedule(opts) {
  onChange = opts.onChange || onChange;
  gradeLookup = opts.gradeLookup || gradeLookup;
  $('schedTerm').addEventListener('change', (e) => { offer.term = e.target.value.trim() || 'next quarter'; save(); onChange(); });
  $('schedPasteBtn').addEventListener('click', () => {
    const pasted = $('schedPaste').value;
    const found = parseOfferings(pasted);
    const fm = pasted.match(/Final Exam\w*\s+((\d{2})\/\d{2}\/\d{4})/i);
    const finalTerm = fm ? ({ 11: 'Fall', 12: 'Fall', 3: 'Winter', 6: 'Spring' }[+fm[2]]) : '';
    const termWarn = finalTerm && !offer.term.toLowerCase().includes(finalTerm.toLowerCase())
      ? ` Heads up: its final is ${fm[1]}, which is ${finalTerm} quarter, not ${offer.term}. Make sure you picked ${offer.term} in the TSS term dropdown.` : '';
    const n = Object.keys(found).length;
    const secs = Object.values(found).reduce((s, c) => s + c.sections.length, 0);
    $('schedStatus').textContent = n
      ? `Added ${Object.keys(found).join(', ')} (${secs} meeting${secs === 1 ? '' : 's'}).${termWarn}`
      : "Couldn't find any class meetings in that text. Copy the class's section list from the TSS Schedule of Classes (it needs days and times), or add it by hand below.";
    if (n) { $('schedPaste').value = ''; addCourses(found); }
  });
  $('manAdd').addEventListener('click', () => {
    const code = normCode($('manCode').value);
    const days = parseDays($('manDays').value);
    const tr = $('manTime').value.match(TIME_RANGE);
    if (!/^[A-Z]+ \d/.test(code) || !days.length || !tr) {
      $('schedStatus').textContent = 'To add by hand, fill in the class (POLI 111), days (MWF or TuTh) and time (10:00am-10:50am).';
      return;
    }
    const pm = /p/i.test(tr[2]) ? 'p' : 'a';
    let start = parseTime(tr[1], /[ap]/i.test(tr[1]) ? undefined : pm);
    const end = parseTime(tr[2], pm);
    if (start > end) start -= 720;
    const type = $('manType').value;
    const sec = { type, num: '', days, start, end, instructor: $('manProf').value.trim(), where: '' };
    sec.key = `${type}-${days.join('')}-${start}`;
    const c = offer.courses[code] || { title: (opts.titleOf && opts.titleOf(code)) || '', sections: [] };
    if (!c.sections.some((s) => s.key === sec.key)) c.sections.push(sec);
    addCourses({ [code]: c });
    $('schedStatus').textContent = `Added ${code}.`;
    ['manCode', 'manDays', 'manTime', 'manProf'].forEach((id) => ($(id).value = ''));
  });
  $('schedClear').addEventListener('click', () => {
    offer.courses = {};
    picks = {};
    save();
    renderSchedule();
    onChange();
  });
  renderSchedule();
}
