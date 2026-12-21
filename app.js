import * as pdfjs from './vendor/pdf.min.mjs';
import { enhanceAll, enhanceSelect } from './dropdown.js?v=01f12c62';
import * as sched from './schedule.js?v=01f12c62';

// "Plan next quarter" (pasting TSS listings, weekly grid, confirmed-offered badges) is switched off for now
// at jackson's request (2026-12-18). Set to true and un-hide #sched in index.html to bring it back.
const SCHEDULE_ON = false;
const isOffered = (code) => SCHEDULE_ON && sched.isOffered(code);
const teaches = (code, prof) => SCHEDULE_ON && sched.teaches(code, prof);
const hasOfferings = () => SCHEDULE_ON && sched.hasOfferings();
const offeredTerm = () => sched.offeredTerm();
pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = { reqs: null, grades: {}, titles: {}, transcript: null, ui: {}, prereqs: {}, have: null };
const marks = JSON.parse(localStorage.getItem('planner.marks') || '{}');

// ---- professors to avoid: a private list kept only in this browser. Never sent anywhere, never in a share link.
const AVOID_KEY = 'planner.avoid';
const avoid = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(AVOID_KEY) || '{}');
    return { names: new Set(Array.isArray(v.names) ? v.names.filter((x) => typeof x === 'string') : []), hide: !!v.hide };
  } catch (e) { return { names: new Set(), hide: false }; }
})();
const isAvoided = (name) => avoid.names.has(name);
function saveAvoid() {
  try { localStorage.setItem(AVOID_KEY, JSON.stringify({ v: 1, names: [...avoid.names], hide: avoid.hide })); } catch (e) { /* storage blocked */ }
}

// ------------------------------------------------------------ transcript

async function pdfLines(file) {
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows = [];
    for (const item of content.items) {
      const [a, b, , , x, y] = item.transform;
      if (!item.str.trim() || Math.abs(b) > 0.01 || a <= 0) continue; // skips the diagonal watermark
      let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
      if (!row) rows.push((row = { y, items: [] }));
      row.items.push({ x, s: item.str });
    }
    rows.sort((r1, r2) => r2.y - r1.y);
    for (const r of rows) {
      r.items.sort((i1, i2) => i1.x - i2.x);
      lines.push(r.items.map((i) => i.s).join(' ').replace(/\s+/g, ' ').trim());
    }
  }
  return lines;
}

const GRADE = '(A\\+|A-|A|B\\+|B-|B|C\\+|C-|C|D|F|P|NP|S|U|W|EW|IP|I)';
const COURSE_ROW = new RegExp(`^([A-Z]{2,5}) (\\d{1,3}[A-Z]{0,3}) (.+?) (\\d{1,2}\\.\\d{2})(?: ${GRADE})?(?: (\\d{1,3}\\.\\d{2}))?(?: .*)?$`);
const TRANSFER_ROW = new RegExp(`^([A-Z]{2,5}) ([A-Z0-9]{1,6}) (.+?) (\\d{1,2}\\.\\d{2}) ${GRADE} ([A-Z0-9]{4}) (LD|UD)(?: ([A-Z]{2,5}) (\\d{1,3}[A-Z]{0,3}))?$`);

function parseTranscript(lines) {
  const t = { college: '', major: '', courses: [], transfers: [], events: [] };
  let term = null;
  let section = 'ucsd';
  for (const line of lines) {
    let m;
    if ((m = line.match(/College:\s*(.+)$/))) t.college = m[1].trim();
    if ((m = line.match(/Major:\s*(.+)$/))) t.major = m[1].trim();
    if (/^Transfer Courses/.test(line)) { section = 'transfer'; continue; }
    if (/^Academic Events/.test(line)) { section = 'events'; continue; }
    if ((m = line.match(/^Term:\s*(.+)$/))) { term = m[1].trim(); section = 'ucsd'; continue; }
    if (section === 'ucsd' && term && (m = line.match(COURSE_ROW))) {
      t.courses.push({ code: `${m[1]} ${m[2]}`, title: m[3], units: +m[4], grade: m[5] || '', term });
    } else if (section === 'transfer' && (m = line.match(TRANSFER_ROW))) {
      t.transfers.push({
        subj: m[1], num: m[2], title: m[3], units: +m[4], grade: m[5], term: m[6], level: m[7],
        approx: m[8] ? `${m[8]} ${m[9]}` : '',
      });
    } else if (section === 'events' && (m = line.match(/^(.*\S)\s+\d{2}\/\d{2}\/\d{4}$/))) {
      t.events.push(m[1]);
    }
  }
  // AP rows look like "AP CH4 Chemistry ..." : subject AP, exam code + score
  t.ap = t.transfers.filter((tr) => tr.subj === 'AP').map((tr) => {
    const m = tr.num.match(/^([A-Z]+)(\d)$/);
    return { exam: tr.title, code: m ? m[1] : '', score: m ? m[2] : '', course: tr.approx };
  });
  t.source = 'pdf';
  return t;
}

// ---- TSS (Triton Student System) Academic History, pasted as text

const TSS_GRADES = new Set(['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'F', 'P', 'NP', 'S', 'U', 'W', 'EW', 'IP', 'I', 'TR']);
const normCode = (subj, num) => `${subj} ${num.replace(/^0+(?=\d)/, '')}`;

function tssTerm(line) {
  const m = line.match(/^(\d{4})\/(\d{4})\s+(Fall|Winter|Spring|Summer)(?:\s+Session\s*(I{1,2}|\d))?/i);
  if (!m) return null;
  const season = m[3].toLowerCase();
  const yy = (season === 'fall' ? m[1] : m[2]).slice(2);
  if (season === 'summer') return `S${m[4] === 'II' || m[4] === '2' ? 2 : 1}${yy}`;
  return `${{ fall: 'FA', winter: 'WI', spring: 'SP' }[season]}${yy}`;
}

/** Splits a pasted page into cells: one per line or tab-separated cell. */
function tssTokens(text) {
  const out = [];
  for (const raw of text.replace(/\u00a0/g, ' ').split(/\n|\t/)) {
    const s = raw.trim().replace(/\s+/g, ' ');
    if (!s || s === '→') continue;
    // a course code that wrapped onto two lines in the browser ("POLI-" then "013D")
    if (/^\d{1,3}[A-Z]{0,3}$/.test(s) && out.length && /^[A-Z]{2,5}-$/.test(out[out.length - 1])) {
      out[out.length - 1] += s;
      continue;
    }
    out.push(s);
  }
  return out;
}

const TSS_CODE = /^([A-Z]{2,5})-\s?(\d{1,3}[A-Z]{0,3})$/;

function parseTSS(text) {
  const t = { college: '', major: '', courses: [], transfers: [], events: [], ap: [], source: 'tss', apUnits: 0 };
  const tok = tssTokens(text);
  let term = null;
  let mode = 'courses';
  const exams = [];
  const internals = [];
  for (let i = 0; i < tok.length; i++) {
    const s = tok[i];
    let m;
    if ((m = s.match(/^(?:College|Undergraduate College)\s*:?\s*(.+)$/i)) && !t.college) { t.college = m[1]; continue; }
    if ((m = s.match(/^(?:Major|Plan|Program)\s*:\s*(.+)$/i)) && !t.major) { t.major = m[1]; continue; }
    if (/^External Work/i.test(s)) { mode = 'external'; continue; }
    if (/^Cumulative Summary/i.test(s)) { mode = 'other'; continue; }
    const tm = tssTerm(s);
    if (tm && mode === 'courses' && /Quarter|Session/i.test(s)) { term = tm; continue; }
    if (mode === 'courses' && term && (m = s.match(TSS_CODE))) {
      // Course | Title (one or more cells) | Units | Grading Option | Grade | Grade Points
      let j = i + 1;
      const title = [];
      while (j < tok.length && !/^\d{1,2}\.\d{2}$/.test(tok[j]) && title.length < 4) title.push(tok[j++]);
      if (!/^\d{1,2}\.\d{2}$/.test(tok[j] || '')) continue;
      const units = +tok[j++];
      const option = /grade|pass|audit|S\/U/i.test(tok[j] || '') ? tok[j++] : '';
      let grade = '';
      if (TSS_GRADES.has(tok[j] || '')) grade = tok[j++];
      if (/^\d+\.\d{3,4}$/.test(tok[j] || '')) j++;
      t.courses.push({ code: normCode(m[1], m[2]), title: title.join(' '), units, grade, option, term });
      i = j - 1;
      continue;
    }
    if (mode === 'external') {
      if (/^AP\d+$/.test(s) && /^AP\s*-\s*/.test(tok[i + 1] || '')) {
        const exam = tok[i + 1].replace(/^AP\s*-\s*/, '');
        let score = '';
        for (let k = i + 2; k < Math.min(tok.length, i + 6); k++) if (/^[1-5]$/.test(tok[k])) { score = tok[k]; break; }
        exams.push({ exam, score });
        i += 1;
        continue;
      }
      if ((m = s.match(TSS_CODE)) || /^XFER(LD|UD)$/.test(s)) {
        internals.push(m ? normCode(m[1], m[2]) : s);
        continue;
      }
      if (/^Advanced Placement Credit$/i.test(s) && /^\d{2}\/\d{2}\/\d{4}$/.test(tok[i + 1] || '') && /^[\d.]+$/.test(tok[i + 2] || '')) {
        t.apUnits = t.apUnits || +tok[i + 2];
      }
      if ((m = s.match(/^Total Units\s*:?\s*([\d.]+)/i)) || (/^Total Units$/i.test(s) && (m = (tok[i + 1] || '').match(/^([\d.]+)/)))) {
        t.apUnits = +m[1];
      }
    }
  }
  exams.forEach((e, k) => {
    const internal = internals[k] || '';
    t.ap.push({ exam: e.exam, score: e.score, course: /^XFER/.test(internal) ? '' : internal });
  });
  if (t.apUnits) t.transfers.push({ subj: 'AP', num: '', title: 'AP credit (total)', units: t.apUnits, grade: 'TR', term: '', level: 'LD', approx: '' });
  return t;
}

// ------------------------------------------------------------ requirement engine

const RANK = { 'A+': 12, A: 11, 'A-': 10, 'B+': 9, B: 8, 'B-': 7, 'C+': 6, C: 5, 'C-': 4, D: 3, F: 0 };
const numOf = (code) => parseInt(code.split(' ')[1], 10);
const subjOf = (code) => code.split(' ')[0];
const isUpper = (code) => numOf(code) >= 100;
const stripR = (code) => (/\d[A-Z]*R$/.test(code) ? code.slice(0, -1) : code);

function matches(req, code) {
  const subj = subjOf(code);
  for (const c of [code, stripR(code)]) {
    if ((req.exclude || []).some((x) => c.startsWith(x))) return false;
    if (req._set && req._set.has(c)) return true;
  }
  const n = numOf(code);
  if (Number.isNaN(n)) return false;
  if ((req.ranges || []).some((r) => r.subj === subj && n >= r.lo && n <= r.hi)) return true;
  if ((req.subjects || []).includes(subj)) return true;
  if ((req.anyRanges || []).some((r) => n >= r.lo && n <= r.hi)) return true;
  if (req.anyCourse) return true;
  return false;
}

function indexReq(req) {
  req._set = new Set([...(req.courses || []), ...(req.groups || []).flat()]);
  (req.regions || []).forEach(indexReq);
}

/** Every class the student has, in one list, with how it may be used. */
function buildPool(t, extraText) {
  const pool = [];
  for (const c of t.courses) {
    const g = c.grade;
    const status = !g || g === 'IP' ? 'ip' : g in RANK ? (RANK[g] > 0 ? 'letter' : 'fail') : g === 'P' || g === 'S' ? 'pass' : 'fail';
    pool.push({ ...c, status, source: 'ucsd' });
  }
  for (const tr of t.transfers) {
    if (tr.subj === 'AP' || !tr.approx) continue; // AP rows are handled below and through the college AP chart
    pool.push({ code: tr.approx, title: tr.title, units: tr.units, grade: tr.grade, term: tr.term, status: 'pass', source: 'transfer' });
  }
  for (const a of t.ap || []) {
    if (a.course && !pool.some((c) => c.code === a.course)) {
      pool.push({ code: a.course, title: `AP ${a.exam} (score ${a.score})`, units: 0, grade: 'TR', term: 'AP', status: 'pass', source: 'ap', exam: a.exam });
    }
  }
  for (const raw of (extraText || '').split(/[,;\n]+/)) {
    const m = raw.trim().toUpperCase().match(/^([A-Z]{2,5})[\s-]*0*(\d{1,3}[A-Z]{0,3})$/);
    if (m && !pool.some((c) => c.code === `${m[1]} ${m[2]}`)) {
      const code = `${m[1]} ${m[2]}`;
      pool.push({ code, title: state.titles[code] || '', units: 0, grade: '', term: 'Added by you', status: 'ip', source: 'extra' });
    }
  }
  pool.forEach((c) => (c.usedFor = []));
  return pool;
}

const okForMajor = (c, minGrade) => c.status === 'ip' || (c.status === 'letter' && RANK[c.grade] >= RANK[minGrade]) || c.source === 'ap' || c.source === 'transfer';
const okForGE = (c) => c.status === 'ip' || c.status === 'pass' || (c.status === 'letter' && RANK[c.grade] >= RANK.D);

/** Choose up to req.count classes from a list, honoring minUpper and distinctSubjects. */
function pick(req, list, already = 0) {
  const want = Math.max(0, (req.count || 0) - already);
  const minUp = Math.max(0, (req.minUpper || 0));
  const up = list.filter((c) => isUpper(c.code));
  const low = list.filter((c) => !isUpper(c.code));
  const ordered = [...up, ...low];
  const got = [];
  const subjects = new Set();
  let lowUsed = 0;
  for (const c of ordered) {
    if (got.length >= want) break;
    if (req.distinctSubjects && subjects.has(subjOf(c.code))) continue;
    if (!isUpper(c.code) && lowUsed >= want - minUp) continue;
    got.push(c);
    subjects.add(subjOf(c.code));
    if (!isUpper(c.code)) lowUsed++;
  }
  // keep transcript order for display
  return got.sort((a, b) => list.indexOf(a) - list.indexOf(b));
}

/** AP credit the college's chart (and the UC-wide rules) give toward each requirement. */
function apGrants(college, t, major) {
  const credit = {};
  const notes = {};
  const charted = new Set();
  const majorSubj = new Set((major && major.subjects) || []);
  const rows = [...(college.apChart || []), ...(state.reqs.universityAp || [])];
  for (const a of t.ap || []) {
    for (const row of rows) {
      const hit = (row.codes || []).includes(a.code) || (row.match && a.exam && new RegExp(row.match, 'i').test(a.exam));
      if (!hit || +a.score < row.min) continue;
      if ((college.apChart || []).includes(row)) charted.add(a.exam);
      // "noncontiguous to major": no credit when the exam's field is the student's major
      if ((row.notMajor || []).some((s) => majorSubj.has(s))) continue;
      for (const [id, n] of Object.entries(row.credit)) {
        credit[id] = (credit[id] || 0) + n;
        (notes[id] = notes[id] || []).push(`AP ${a.exam || a.code} (${a.score})`);
      }
    }
  }
  for (const [id, cap] of Object.entries(college.apCaps || {})) if (credit[id] > cap) credit[id] = cap;
  return { credit, notes, charted };
}

function evaluate(major, minor, college, t, pool) {
  const out = { major: [], minor: [], ge: [], univ: [] };
  const majorSubj = new Set(major.subjects || []);

  // --- major: a class can fill only one major slot
  const used = new Set();
  const evalMajorReq = (req, usedSet, minGrade, blocked) => {
    if (req.type === 'info') return { req, got: [], ap: [], have: 0, count: 0, need: 0, info: true };
    if (req.type === 'manual') { const m = !!marks[req.id]; return { req, got: [], ap: [], have: m ? 1 : 0, count: 1, need: m ? 0 : 1, marked: m }; }
    const free = pool.filter((c) => (okForMajor(c, req.minGrade || minGrade) || (req.passOk && c.status === 'pass')) && !usedSet.has(c) && !(blocked && blocked.has(c)));
    let got = [];
    if (req.type === 'region') {
      // pick-one-track requirements (e.g. an engineering depth): plan with the track you've done the most of
      const ui = state.ui[req.id] || {};
      const scored = req.regions.map((region) => {
        const cnt = region.count || req.count;
        const g = pick({ count: cnt }, free.filter((c) => matches(region, c.code)));
        return { region, got: g, apR: 0, cnt, upper: g.filter((c) => isUpper(c.code)).length, lower: g.filter((c) => !isUpper(c.code)).length };
      });
      const best = scored.find((r) => r.region.name === ui.region) || scored.reduce((a, b) => (b.got.length / b.cnt > a.got.length / a.cnt ? b : a));
      best.got.forEach((c) => { usedSet.add(c); c.usedFor.push(`${req.name}: ${best.region.name}`); });
      return { ...result({ ...req, count: best.cnt }, best.got, 0), req, count: best.cnt, regions: scored, chosen: best };
    }
    if (req.type === 'groups') {
      for (const group of req.groups) {
        const hit = free.find((c) => !got.includes(c) && (group.includes(c.code) || group.includes(stripR(c.code))));
        if (hit && got.length < req.count) got.push(hit);
      }
    } else if (req.type === 'all') {
      for (const code of req.courses) {
        const hit = free.find((c) => c.code === code || stripR(c.code) === code);
        if (hit) got.push(hit);
      }
    } else {
      got = pick(req, free.filter((c) => matches(req, c.code)));
    }
    got.forEach((c) => { usedSet.add(c); c.usedFor.push(req.name); });
    return result(req, got, 0);
  };
  for (const req of major.requirements) out.major.push(evalMajorReq(req, used, major.minGrade));
  const majorUpper = new Set([...used].filter((c) => isUpper(c.code)));

  // --- minor: its own classes, not ones already used for the major
  if (minor) {
    const mUsed = new Set();
    for (const req of minor.requirements) out.minor.push(evalMajorReq(req, mUsed, 'C-', used));
    for (const c of mUsed) if (isUpper(c.code)) majorUpper.add(c);
  }

  // --- AP credit that the college chart applies to GE
  const ap = apGrants(college, t, major);

  // --- GE: no double counting between GE areas, and no upper-division major classes
  const geUsed = new Set();
  const regionPicks = {};
  const evalGE = (req) => {
    const free = pool.filter((c) => okForGE(c)
      && !(c.source === 'ap' && ap.charted.has(c.exam))
      && (req.overlapOk || (!geUsed.has(c) && !majorUpper.has(c)))
      && !(req.outsideMajor && (majorSubj.has(subjOf(c.code)) || used.has(c))));
    if (req.type === 'event') {
      const byAP = (ap.credit[req.id] || 0) > 0;
      const done = t.events.some((e) => e.includes(req.event)) || byAP || !!marks[req.id];
      return { req, have: done ? 1 : 0, need: done ? 0 : 1, got: [], ap: ap.notes[req.id] || [], count: 1, marked: !!marks[req.id] && !byAP, unknown: t.source !== 'pdf' };
    }
    if (req.type === 'manual') {
      const done = !!marks[req.id];
      return { req, have: done ? 1 : 0, need: done ? 0 : 1, got: [], ap: [], count: 1, marked: done };
    }
    if (req.type === 'units' || req.type === 'upperUnits') {
      const passed = pool.filter((c) => c.status === 'letter' || c.status === 'pass');
      let units = passed.filter((c) => c.source === 'ucsd' && (req.type === 'units' || isUpper(c.code))).reduce((s, c) => s + c.units, 0);
      for (const tr of t.transfers) if (req.type === 'units' || tr.level === 'UD') units += tr.units;
      return { req, have: units, need: Math.max(0, req.count - units), got: [], ap: [], count: req.count, isUnits: true };
    }
    if (req.type === 'region') {
      const ui = state.ui[req.id] || {};
      let regions = req.regions;
      if (req.outsideMajor) regions = regions.filter((r) => !(r.subjects || []).some((s) => majorSubj.has(s)));
      const other = req.pairWith && regionPicks[req.pairWith];
      if (other) regions = regions.filter((r) => r.name !== other.name && (!r.area || r.area !== other.area));
      const scored = regions.map((region) => {
        const hits = free.filter((c) => matches(region, c.code));
        const apR = Math.min(req.count, ap.credit['@' + region.name] || 0);
        const got = pick({ count: req.count, minUpper: req.minUpper }, hits, apR);
        return { region, got, apR, upper: got.filter((c) => isUpper(c.code)).length, lower: got.filter((c) => !isUpper(c.code)).length };
      });
      const want = (req.id === 'region' && $('region').value) || ui.region;
      const best = scored.find((r) => r.region.name === want) || scored.reduce((a, b) => (b.got.length + b.apR > a.got.length + a.apR ? b : a));
      regionPicks[req.id] = best.region;
      best.got.forEach((c) => { geUsed.add(c); c.usedFor.push(`${req.name}: ${best.region.name}`); });
      const r = result(req, best.got, best.apR);
      return { ...r, ap: best.apR ? ap.notes['@' + best.region.name] || [] : [], regions: scored, chosen: best };
    }
    let got = [];
    const apN = Math.min(req.count || (req.courses || []).length, ap.credit[req.id] || 0);
    if (req.type === 'all') {
      for (const code of req.courses) {
        const hit = free.find((c) => c.code === code || stripR(c.code) === code);
        if (hit) got.push(hit);
      }
    } else if (req.type === 'groups') {
      // AP credit can name a group ("rev-bcp.0" = the biology group); unnamed credit fills any group
      let apG = 0;
      req.groups.forEach((group, gi) => {
        if ((ap.credit[`${req.id}.${gi}`] || 0) > 0) { apG += 1; return; }
        const hit = free.find((c) => !got.includes(c) && (group.includes(c.code) || group.includes(stripR(c.code))));
        if (hit && got.length + apN + apG < req.count) got.push(hit);
      });
      got.forEach((c) => { if (!req.overlapOk) geUsed.add(c); c.usedFor.push(req.name); });
      const notes = Object.keys(ap.notes).filter((k) => k === req.id || k.startsWith(req.id + '.')).flatMap((k) => ap.notes[k]);
      return { ...result(req, got, Math.min(req.count, apN + apG)), ap: notes };
    } else {
      got = pick(req, free.filter((c) => matches(req, c.code)), apN);
    }
    got.forEach((c) => { if (!req.overlapOk) geUsed.add(c); c.usedFor.push(req.name); });
    return { ...result(req, got, apN), ap: ap.notes[req.id] || [] };
  };
  out.ge = college.requirements.map(evalGE);
  out.univ = state.reqs.university.map(evalGE);
  return out;
}

function result(req, got, ap) {
  const count = req.count || (req.courses || req.groups || []).length;
  const have = Math.min(count, got.length + ap);
  return { req, got, ap: [], have, count, need: marks[req.id] ? 0 : count - have, marked: !!marks[req.id] && count - have > 0 };
}

/** Classes that would still count toward a requirement. */
function candidates(res, pool, major) {
  const { req } = res;
  const majorSubj = new Set((major && major.subjects) || []);
  const taken = new Set(pool.filter((c) => c.status !== 'fail').flatMap((c) => [c.code, stripR(c.code)]));
  const source = res.chosen ? res.chosen.region : req;
  let codes = new Set(source.courses || []);
  if (req.type === 'groups') {
    codes = new Set(req.groups.filter((g) => !res.got.some((c) => g.includes(c.code) || g.includes(stripR(c.code)))).flat());
  }
  if ((source.ranges || []).length || (source.subjects || []).length || source.anyCourse || (source.anyRanges || []).length) {
    for (const code of Object.keys(state.grades)) if (matches(source, code)) codes.add(code);
  }
  return [...codes].filter((c) => !taken.has(c) && matches(source, c) && !(req.outsideMajor && majorSubj.has(subjOf(c))));
}

// ------------------------------------------------------------ rendering

const letterFor = (g) => (g >= 3.85 ? 'A' : g >= 3.5 ? 'A-' : g >= 3.15 ? 'B+' : g >= 2.85 ? 'B' : g >= 2.5 ? 'B-' : g >= 2.15 ? 'C+' : g >= 1.85 ? 'C' : 'C-');
const colorFor = (g) => (g >= 3.5 ? '#1a7f4b' : g >= 3.0 ? '#00629b' : g >= 2.5 ? '#c69214' : '#b5452c');

/** Same person? Grade data writes "Last, First M."; TSS writes "First Last". */
function teachesName(gradeName, tssName) {
  const parts = (n) => {
    const x = String(n || '').toLowerCase().replace(/[^a-z, ]/g, '');
    if (x.includes(',')) { const [l, f] = x.split(',').map((y) => y.trim()); return [l, (f || '')[0] || '']; }
    const w = x.split(' ').filter(Boolean); return [w.pop() || '', (w[0] || '')[0] || ''];
  };
  const [l1, f1] = parts(gradeName); const [l2, f2] = parts(tssName);
  return !!l1 && l1 === l2 && (!f1 || !f2 || f1 === f2);
}

// ---- recency: "last 3 years" = the last three academic years in the data (FA23-SP26 for data ending SP26)
const SEASON = { WI: 1, SP: 2, S1: 3, S2: 3, S3: 3, SU: 3, FA: 4 };
const termKey = (label) => { const m = /^([A-Z]{2}|S\d)(\d{2})$/.exec(label || ''); return m ? (2000 + +m[2]) * 10 + (SEASON[m[1]] || 0) : 0; };
const termName = (label) => { const m = /^([A-Z]{2}|S\d)(\d{2})$/.exec(label || ''); return m ? `${{ FA: 'Fall', WI: 'Winter', SP: 'Spring' }[m[1]] || 'Summer'} 20${m[2]}` : label; };
let recentCutoffKey = null;
function recentCutoff() {
  if (recentCutoffKey === null) {
    let max = 0;
    for (const list of Object.values(state.grades)) for (const r of list) max = Math.max(max, termKey(r.l));
    const y = Math.floor(max / 10); const ayStart = max % 10 === 4 ? y : y - 1;
    recentCutoffKey = max ? (ayStart - 2) * 10 + 4 : 0;
  }
  return recentCutoffKey;
}
const recentLabel = () => { const k = recentCutoff(); return `Fall ${Math.floor(k / 10)}`; };
const isRecent = (r) => termKey(r.l) >= recentCutoff();

// ---- "usually offered next quarter": a guess from past terms in the grade data (not the real schedule)
const SEASON_NAME = { WI: 'Winter', SP: 'Spring', FA: 'Fall' };
function nextSeason() {
  const m = new Date().getMonth() + 1; // Sep-Dec -> Winter, Jan-Mar -> Spring, Apr-Aug -> Fall
  return m >= 9 ? 'WI' : m <= 3 ? 'SP' : 'FA';
}
let pastTermsCache = null;
/** The last three terms of the next quarter's season that have data, e.g. WI24, WI25, WI26. */
function pastSameSeason() {
  if (!pastTermsCache) {
    const season = nextSeason();
    const all = new Set();
    for (const list of Object.values(state.grades)) for (const r of list) for (const h of r.h) if (h[0].startsWith(season)) all.add(h[0]);
    pastTermsCache = [...all].sort((a, b) => termKey(b) - termKey(a)).slice(0, 3);
  }
  return pastTermsCache;
}
const usualLabel = () => `Usually ${SEASON_NAME[nextSeason()]}`;
/** How many of the last three same-season terms this class ran (with 10+ students). */
function usualCount(code) {
  const past = new Set(pastSameSeason());
  const ran = new Set();
  for (const r of state.grades[code] || []) for (const h of r.h) if (past.has(h[0])) ran.add(h[0]);
  return ran.size;
}
const usuallyOffered = (code) => usualCount(code) >= 2;
/** The most recent same-season term this professor taught the class, if within the last three. */
function profSeason(r) {
  const past = pastSameSeason();
  return r.h.map((h) => h[0]).filter((t) => past.includes(t)).sort((a, b) => termKey(b) - termKey(a))[0] || '';
}

function gradeRows(codes) {
  const since = +$('since').value;
  const minN = +$('minN').value;
  const rows = [];
  const older = []; // classes whose only data is from before the chosen year
  const without = []; // classes with no public grade data at all
  const only = hasOfferings() && $('onlyOffered').checked;
  const onlyUsual = $('onlyUsual') && $('onlyUsual').checked;
  for (const code of codes) {
    if (only && !isOffered(code)) continue;
    if (onlyUsual && !usuallyOffered(code)) continue;
    const all = state.grades[code] || [];
    const list = all.filter((r) => r.y >= since && r.n >= minN);
    if (list.length) { list.forEach((r) => rows.push({ code, ...r })); continue; }
    const old = all.filter((r) => r.n >= Math.min(minN, 10));
    if (old.length) old.forEach((r) => older.push({ code, ...r }));
    else without.push(code);
  }
  // professors who taught the class in the last 3 years come first; GPA ranks within each group
  // professors on your avoid list go to the bottom (or are hidden if you chose that)
  const byRecent = (a, b) => isAvoided(a.p) - isAvoided(b.p) || isRecent(b) - isRecent(a) || b.g - a.g || b.n - a.n;
  rows.sort(byRecent);
  older.sort(byRecent);
  without.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  let hidden = 0;
  if (avoid.hide && avoid.names.size) {
    const keep = (r) => !isAvoided(r.p) || (hidden++, false);
    return { rows: rows.filter(keep), older: older.filter(keep), without, hidden };
  }
  return { rows, older, without, hidden };
}

const MIX = [
  ['A', '#1a7f4b'], ['B', '#00629b'], ['C', '#c69214'], ['D', '#d9822b'], ['F', '#b5452c'], ['W', '#9aa5b1'],
];
const SOURCE = { R: 'Registrar (records request)' };
const rowStore = new Map();
let rowSeq = 0;

function mixBar(d, wide) {
  if (!d) return '<span class="mix-none">average only</span>';
  const total = d.reduce((a, b) => a + b, 0) || 1;
  const tip = MIX.map(([k], i) => `${k}: ${d[i]} (${Math.round((100 * d[i]) / total)}%)`).join(' · ');
  const segs = MIX.map(([, color], i) => (d[i] ? `<b style="width:${(100 * d[i]) / total}%;background:${color}"></b>` : '')).join('');
  return `<span class="mix${wide ? ' wide' : ''}" title="${tip}">${segs}</span>`;
}

function historyHTML(r) {
  const body = r.h.map(([term, g, n, src, d]) => `
    <tr><td>${esc(term)}</td><td class="num"><b>${g.toFixed(2)}</b></td><td class="num">${n.toLocaleString()}</td>
    <td>${mixBar(d || null, true)}</td><td>${d ? MIX.map(([k], i) => `${k} ${d[i]}`).join(' · ') : ''}</td><td class="src">${esc(SOURCE[src])}</td></tr>`).join('');
  return `<div class="hist"><table><thead><tr><th>Term</th><th class="num">GPA</th><th class="num">Students</th><th>Grade mix</th><th>Counts</th><th>Source</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

// ---- details shown when a row is opened
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
function sumTerms(h) {
  // h: [[term, gpa, n, src, dist]] -> totals
  const d = [0, 0, 0, 0, 0, 0]; let n = 0; let pts = 0;
  for (const [, g, k, , dist] of h) { n += k; pts += g * k; if (dist) dist.forEach((x, i) => (d[i] += x)); }
  const graded = d.slice(0, 5).reduce((a, b) => a + b, 0);
  return { n, gpa: n ? pts / n : null, d, graded, all: graded + d[5] };
}
function seasonsText(labels) {
  const c = { Fall: 0, Winter: 0, Spring: 0 };
  for (const t of labels) { const s = { FA: 'Fall', WI: 'Winter', SP: 'Spring' }[t.slice(0, 2)]; if (s) c[s]++; }
  const parts = Object.entries(c).filter(([, k]) => k).map(([s, k]) => `${s} ${k}×`);
  return parts.length ? parts.join(', ') : 'none';
}
/** Prerequisite groups (from the catalog) that nothing in the student's record covers yet.
 * Each group is satisfied by any one of its classes. Returns null when the catalog lists none. */
function prereqInfo(code) {
  const p = state.prereqs[code] || state.prereqs[stripR(code)];
  if (!p) return null;
  const have = state.have;
  const missing = have ? p.all.filter((g) => !g.some((c) => have.has(c))) : null;
  return { groups: p.all, soft: !!p.soft, missing };
}
const orList = (g) => g.join(' or ');

// Rate My Professors: a plain search link on their site (school 1079). Nothing is fetched from them; the
// student's browser only goes there if they click. "Last, First Middle" -> "First Last" searches best.
const RMP_SCHOOL = 1079;
function rmpURL(name) {
  const [last, rest = ''] = name.split(',').map((x) => x.trim());
  const first = rest.split(/\s+/)[0] || '';
  return `https://www.ratemyprofessors.com/search/professors/${RMP_SCHOOL}?q=${encodeURIComponent(`${first} ${last}`.trim())}`;
}
const rmpLink = (name, big) => `<a class="rmp${big ? ' big' : ''}" href="${esc(rmpURL(name))}" target="_blank" rel="noopener noreferrer" title="Search Rate My Professors for ${esc(name)} (opens their site in a new tab)"><span aria-hidden="true">★</span> ${big ? 'Read reviews on Rate My Professors' : 'Reviews'} ↗</a>`;
function prereqTag(code) {
  const p = prereqInfo(code);
  if (!p || !p.missing || !p.missing.length) return '';
  const tip = `${p.soft ? 'May need' : 'Needs'} ${p.missing.map(orList).join(', and ')} first. ${p.missing.length === 1 ? 'That isn\'t' : 'Those aren\'t'} in your record or your classes added above. ${p.soft ? 'The catalog wording leaves room (an equivalent class, an AP score, or instructor consent may count). ' : ''}Check the catalog before enrolling.`;
  return `<em class="prereq" title="${esc(tip)}">${p.soft ? 'check prereqs' : 'missing prereq'}</em>`;
}
function prereqBlock(code) {
  const p = prereqInfo(code);
  if (!p) return '<div class="prq"><span class="d-sub">Prerequisites <span class="prq-good">none listed</span></span></div>';
  const chips = p.groups.map((g) => {
    const state_ = !p.missing ? 'unk' : p.missing.includes(g) ? 'miss' : 'ok';
    return `<span class="prq-chip ${state_}">${state_ === 'ok' ? '✓ ' : state_ === 'miss' ? '! ' : ''}${esc(orList(g))}</span>`;
  }).join('<span class="prq-and">and</span>');
  const note = p.soft ? '<p class="prq-note">Catalog wording is loose: an equivalent class, AP score or instructor consent may also count.</p>' : '';
  const head = p.missing && p.missing.length ? `<span class="prq-warn">missing ${p.missing.length}</span>` : p.missing ? '<span class="prq-good">all met</span>' : '';
  return `<div class="prq"><span class="d-sub">Prerequisites ${head}</span><div class="prq-row">${chips}</div>${note}</div>`;
}
function prereqLine(code) {
  const p = prereqInfo(code);
  if (!p) return ['Prerequisites', 'none listed in the 2026-27 catalog'];
  const parts = p.groups.map((g) => {
    const ok = p.missing && !p.missing.includes(g);
    return `${ok ? '✓ ' : ''}${esc(orList(g))}`;
  });
  let v = parts.join('; and ');
  if (p.soft) v += ' <span class="muted">(catalog wording is loose; other routes may count)</span>';
  if (p.missing && p.missing.length) v += ` <span class="warn">· missing ${p.missing.length}</span>`;
  return ['Prerequisites', v];
}

function detailsHTML(r) {
  const cut = recentCutoff();
  const since = recentLabel();
  // this professor
  const all = sumTerms(r.h);
  const recH = r.h.filter(([t]) => termKey(t) >= cut);
  const rec = sumTerms(recH);
  const avgSize = r.h.length ? Math.round(all.n / r.h.length) : 0;
  let trend = '';
  if (recH.length && recH.length < r.h.length) {
    const before = sumTerms(r.h.filter(([t]) => termKey(t) < cut));
    const diff = rec.gpa - before.gpa;
    trend = Math.abs(diff) < 0.1 ? 'about the same as before' : diff > 0 ? `higher grades than before (+${diff.toFixed(2)})` : `lower grades than before (${diff.toFixed(2)})`;
  }
  // the whole class, every professor
  const profs = state.grades[r.code] || [];
  const termsAll = new Set(); const termsRecent = new Set();
  const hAll = [];
  for (const p of profs) for (const h of p.h) { termsAll.add(h[0]); if (termKey(h[0]) >= cut) termsRecent.add(h[0]); hAll.push(h); }
  const cls = sumTerms(hAll);
  const lastClass = [...termsAll].sort((a, b) => termKey(b) - termKey(a))[0];
  const recentProfs = profs.filter((p) => termKey(p.l) >= cut).map((p) => ({ p: p.p, ...sumTerms(p.h.filter(([t]) => termKey(t) >= cut)) }))
    .sort((a, b) => b.gpa - a.gpa);
  const rank = recentProfs.findIndex((p) => p.p === r.p);
  const nextUp = hasOfferings() && isOffered(r.code)
    ? (profs.filter((p) => teaches(r.code, p.p)).map((p) => p.p).join(', ') || 'a professor with no grade history here') : '';
  const ratio = (a, b) => (b ? a / b : 0);
  const gpaW = (g) => Math.max(4, Math.min(100, ((g - 1.5) / 2.5) * 100));
  const tile = (lbl, big, sub = '', meter = null, color = 'var(--blue)', tip = '') => `<div class="tile"${tip ? ` title="${esc(tip)}"` : ''}>
      <span class="t-lbl">${lbl}</span><b class="t-big">${big}</b>${sub ? `<span class="t-sub">${sub}</span>` : ''}
      ${meter == null ? '' : `<span class="meter"><i style="width:${Math.max(2, Math.min(100, meter * 100))}%;background:${color}"></i></span>`}</div>`;
  const gpaTile = (lbl, g, sub, tip) => tile(lbl, `${g.toFixed(2)} <small>${letterFor(g)}</small>`, sub, gpaW(g) / 100, colorFor(g), tip);
  const trendChip = trend ? `<span class="chip-t ${/higher/.test(trend) ? 'up' : /lower/.test(trend) ? 'down' : 'flat'}">${/higher/.test(trend) ? '▲' : /lower/.test(trend) ? '▼' : '●'} ${esc(trend)}</span>` : '';
  const usual = usualCount(r.code); const ofN = pastSameSeason().length;
  const seasonChip = `<span class="chip-t ${usual >= 2 ? 'up' : 'flat'}" title="A guess from ${esc(pastSameSeason().join(', '))}, not the real schedule">${usual >= 2 ? '✓ Usually' : usual ? 'Sometimes' : 'Rarely'} runs in ${SEASON_NAME[nextSeason()]} · ${usual} of ${ofN}</span>`;
  const board = recentProfs.slice(0, 3).map((p, i) => `<li class="${p.p === r.p ? 'me' : ''}"><span class="b-rank">${i + 1}</span><span class="b-name">${esc(p.p)}${isAvoided(p.p) ? ' <em class="avoid-tag" title="On your avoid list" aria-label="on your avoid list">⊘</em>' : ''}</span><span class="b-bar"><i style="width:${gpaW(p.gpa)}%;background:${colorFor(p.gpa)}"></i></span><b>${p.gpa.toFixed(2)}</b></li>`).join('');
  const headline = rec.n ? rec : all;
  const stat = (big, lbl) => `<span class="kv"><b>${big}</b><small>${lbl}</small></span>`;
  return `<div class="details">
    <section class="d-card d-class">
      <header class="d-head"><div><span class="d-kicker">Class</span><h5>${esc(r.code)}</h5></div>${seasonChip}</header>
      <div class="tiles two">
        ${gpaTile('Class avg GPA', cls.gpa, `${cls.n.toLocaleString()} students, all professors`)}
        ${tile('Got an A', pct(cls.d[0], cls.graded), `${pct(cls.d[3] + cls.d[4], cls.graded)} D or F`, ratio(cls.d[0], cls.graded), '#1a7f4b')}
      </div>
      ${board ? `<div class="board"><span class="d-sub">Highest averages since ${esc(since)}</span><ol>${board}</ol></div>` : ''}
      ${nextUp ? `<p class="d-foot">Offered ${esc(offeredTerm())}: ${esc(nextUp)}</p>` : ''}
      ${prereqBlock(r.code)}
    </section>
    <section class="d-card d-prof">
      <header class="d-head"><div><span class="d-kicker">Professor</span><h5>${esc(r.p)}</h5></div></header>
      <div class="kvs">
        ${stat(`${headline.gpa.toFixed(2)} <i>${letterFor(headline.gpa)}</i>`, rec.n ? `avg since ${esc(since)}` : 'avg GPA')}
        ${stat(pct(all.d[0], all.graded), 'got an A')}
        ${stat(pct(all.d[3] + all.d[4], all.graded), 'D or F')}
        ${stat(pct(all.d[5], all.all), 'withdrew')}
      </div>
      ${trendChip || (rank >= 0 && recentProfs.length > 1) ? `<div class="chips">${trendChip}${rank >= 0 && recentProfs.length > 1 ? `<span class="chip-t rank">#${rank + 1} of ${recentProfs.length} recent professors</span>` : ''}</div>` : ''}
      <p class="d-foot">${r.h.length} term${r.h.length === 1 ? '' : 's'} taught · last ${esc(termName(r.l))} · about ${avgSize} students per class</p>
      ${rmpLink(r.p, true)}
      <button type="button" class="link avoid-toggle" data-avoid="${esc(r.p)}">${isAvoided(r.p) ? 'Take off my avoid list' : 'Add to my avoid list'}</button>
    </section>
  </div>`;
}

function tableHTML(rows, limit) {
  if (!rows.length) return '<p class="empty">No professors match the current filters. Try an earlier year or a lower minimum.</p>';
  let lastRecent = null;
  let inAvoid = false;
  const body = rows.slice(0, limit).map((r, i) => {
    const id = ++rowSeq;
    const rec = isRecent(r);
    const av = isAvoided(r.p);
    let sep = '';
    if (av && !inAvoid) {
      sep = '<tr class="tier avoid-tier"><td colspan="7">Professors on your avoid list</td></tr>';
      inAvoid = true;
    } else if (!av && lastRecent === true && !rec) {
      sep = `<tr class="tier"><td colspan="7">Last taught before ${esc(recentLabel())}: may not be teaching this class anymore</td></tr>`;
    }
    inAvoid = av;
    lastRecent = rec;
    rowStore.set(id, r);
    const aNote = r.d ? `${r.a}% A` : '';
    return `${sep}
    <tr class="prow${teaches(r.code, r.p) ? ' hot' : ''}${rec ? ' recent' : ' stale'}${av ? ' avoided' : ''}" style="--i:${Math.min(i, 12)}" data-id="${id}" tabindex="0" title="Click for class and professor details">
      <td class="course"><b>${esc(r.code)}</b>${isOffered(r.code) ? `<em class="offered" title="Confirmed: you pasted it from the TSS Schedule of Classes">${esc(offeredTerm())}</em>` : usuallyOffered(r.code) ? `<em class="usual" title="A guess from past terms: this class ran in ${usualCount(r.code)} of ${esc(pastSameSeason().join(', '))}. Not the real schedule; check TSS.">${esc(usualLabel())}</em>` : ''}${prereqTag(r.code)}<span>${esc(state.titles[r.code] || '')}</span></td>
      <td>${esc(r.p)} ${av ? '<em class="avoid-tag" title="On your private avoid list">Avoiding</em> ' : ''}${rmpLink(r.p)}${teaches(r.code, r.p) ? `<em class="teaching">Teaching ${esc(offeredTerm())}</em>` : profSeason(r) ? `<em class="usual-prof" title="This professor taught it in ${esc(profSeason(r))}. A guess, not the real schedule.">taught ${esc(profSeason(r))}</em>` : ''}</td>
      <td><span class="gpa">${r.g.toFixed(2)}<span class="letter">${letterFor(r.g)}</span><i><b style="width:${Math.max(4, Math.min(100, ((r.g - 1.5) / 2.5) * 100))}%;background:${colorFor(r.g)}"></b></i></span></td>
      <td>${mixBar(r.d)}<span class="anote">${aNote}</span></td>
      <td class="num">${r.n.toLocaleString()}</td>
      <td class="num">${r.t}</td>
      <td>${esc(r.l)}${rec ? `<em class="recent-tag" title="Taught since ${esc(recentLabel())}, so more likely to teach it again">recent</em>` : ''}<span class="caret">▸</span></td>
    </tr>`;
  }).join('');
  return `<div class="tbl-wrap"><table class="ptable">
    <thead><tr><th>Class</th><th>Professor</th><th title="Average grade this professor gave letter-graded students in this class. It does not measure workload or teaching quality.">Avg GPA given</th><th title="Share of A, B, C, D, F and W (withdrew) grades across every term this professor taught it">Grade mix</th><th class="num" title="Letter-graded students behind the average">Students</th><th class="num" title="Terms this professor taught the class (sections under 10 students are left out)">Terms</th><th title="The most recent term with grade data">Last taught</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

function toggleHistory(tr) {
  const next = tr.nextElementSibling;
  if (next && next.classList.contains('hrow')) {
    next.remove();
    tr.classList.remove('open');
    return;
  }
  const r = rowStore.get(+tr.dataset.id);
  if (!r) return;
  const row = document.createElement('tr');
  row.className = 'hrow';
  row.innerHTML = `<td colspan="7">${detailsHTML(r)}${historyHTML(r)}</td>`;
  tr.after(row);
  tr.classList.add('open');
}

document.addEventListener('click', (e) => {
  if (e.target.closest('a')) return; // links (like Rate My Professors) open without toggling the row
  const tr = e.target.closest('tr.prow');
  if (tr) toggleHistory(tr);
});
document.addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('a')) return;
  const tr = e.target.closest && e.target.closest('tr.prow');
  if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleHistory(tr); }
});

function courseAverage(code) {
  const rows = state.grades[code] || [];
  const n = rows.reduce((s, r) => s + r.n, 0);
  if (!n) return '';
  const g = rows.reduce((s, r) => s + r.g * r.n, 0) / n;
  return ` <span class="cavg">class average ${g.toFixed(2)} across ${rows.length} professor${rows.length === 1 ? '' : 's'}</span>`;
}

function chips(list, cls = '') {
  return list.map((c) => `<span class="chip ${c.status === 'ip' ? 'ip' : cls}">${esc(c.code)}${c.status === 'ip' ? ' (in progress)' : c.grade ? ' · ' + esc(c.grade) : ''}</span>`).join('');
}

function renderReq(res, pool, container, major) {
  const { req } = res;
  const ui = (state.ui[req.id] = state.ui[req.id] || { all: false, q: '', level: 'any' });
  const done = res.need <= 0;
  const el = document.createElement('details');
  el.className = 'req';
  el.open = ui.open ?? false; // every section starts closed; the summary line shows where it stands
  el.addEventListener('toggle', () => (ui.open = el.open));

  const progress = res.info ? '' : res.isUnits ? `${res.have} of ${res.count} units` : `${res.have} of ${res.count} done`;
  const pill = res.info ? '<span class="pill info">Browse</span>' : done ? `<span class="pill done">${res.marked ? 'Marked done' : 'Complete'}</span>`
    : `<span class="pill need">${res.isUnits ? res.need + ' units to go' : res.need + ' to go'}</span>`;
  const frac = res.info ? null : Math.min(1, res.count ? (res.marked ? 1 : res.have / res.count) : 0);
  const gotNames = [...res.got.map((c) => c.code), ...res.ap];
  let sub = res.info ? 'Browse classes and professors' : res.marked ? 'Marked done by you'
    : gotNames.length ? `Counted: ${gotNames.slice(0, 4).join(', ')}${gotNames.length > 4 ? ` +${gotNames.length - 4} more` : ''}`
      : done ? 'Satisfied' : 'Nothing counted yet';
  if (req.type === 'region' && res.chosen && !res.marked) sub = `${res.chosen.region.name}${req.id === 'region' && !$('region').value ? ' (closest so far)' : ''}. ${sub}`;
  const tone = res.info ? 'info' : done ? 'done' : res.have > 0 ? 'part' : 'none';
  el.classList.add(`r-${tone}`);
  el.innerHTML = `<summary><span class="r-main"><span class="title">${esc(req.name)}</span><span class="r-sub">${esc(sub)}</span>${frac == null ? '' : `<span class="meter r-meter"><i style="width:${Math.max(frac ? 3 : 0, frac * 100)}%"></i></span>`}</span><span class="progress">${progress}</span>${pill}</summary><div class="body"></div>`;
  const body = el.querySelector('.body');

  let html = req.note ? `<p class="note">${esc(req.note)}</p>` : '';
  if (res.got.length || res.ap.length) {
    html += `<p class="have">Counted: ${chips(res.got, 'ok')}${res.ap.map((a) => `<span class="chip ok">${esc(a)}</span>`).join('')}</p>`;
  }
  if (req.type === 'event' && !res.marked) {
    html += `<p class="note">${res.ap.length ? 'Cleared by your AP score.' : done ? 'Your transcript shows this as satisfied.' : res.unknown
      ? 'The TSS Academic History page doesn\'t show this. If your degree audit says it is done, mark it done.'
      : 'Not shown as satisfied on your transcript. Ask your college advisor how to clear it.'}</p>`;
  }
  if (res.isUnits) html += `<p class="note">Counts units passed here plus transfer and AP credit shown on your transcript.</p>`;
  body.innerHTML = html;

  const canList = !['event', 'units', 'upperUnits', 'manual'].includes(req.type);
  const canMark = !res.info && !res.isUnits;
  if (canMark && (!done || res.marked)) {
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.innerHTML = `<button class="link">${res.marked ? 'Undo "marked as done"' : 'Mark as done (exam, petition, or advisor approval)'}</button>`;
    actions.querySelector('button').onclick = () => {
      if (marks[req.id]) delete marks[req.id]; else marks[req.id] = true;
      localStorage.setItem('planner.marks', JSON.stringify(marks));
      render();
    };
    body.appendChild(actions);
  }
  if (canList && (!done || res.info)) {
    if (req.type === 'region') {
      const label = (r) => `${r.region.name}${r.got.length + (r.apR || 0) ? ` (${r.got.length + (r.apR || 0)} done)` : ''}`;
      if (res.regions.length > 8) {
        const wrap = document.createElement('label');
        wrap.className = 'region-pick';
        wrap.innerHTML = `Plan this with <select>${res.regions.map((r) => `<option value="${esc(r.region.name)}" ${r === res.chosen ? 'selected' : ''}>${esc(label(r))}</option>`).join('')}</select>`;
        wrap.querySelector('select').onchange = (e) => { ui.region = e.target.value; syncRegionPick(req, ui.region); render(); };
        body.appendChild(wrap);
        enhanceSelect(wrap.querySelector('select'));
      } else {
        const tabs = document.createElement('div');
        tabs.className = 'tabs';
        tabs.innerHTML = res.regions.map((r) => `<button class="${r === res.chosen ? 'on' : ''}" data-r="${esc(r.region.name)}">${esc(label(r))}</button>`).join('');
        tabs.onclick = (e) => { if (e.target.dataset.r) { ui.region = e.target.dataset.r; syncRegionPick(req, ui.region); render(); } };
        body.appendChild(tabs);
      }
      const upNeed = Math.max(0, req.minUpper - res.chosen.upper);
      if (res.chosen.lower >= req.count - req.minUpper || upNeed >= res.need) ui.level = ui.levelSet ? ui.level : 'upper';
      const p = document.createElement('p');
      p.className = 'note';
      const where = req.where || (req.id === 'region' ? 'region' : req.regions.length > 20 ? 'department' : 'theme');
      p.textContent = upNeed >= res.need && upNeed > 0
        ? `You need ${res.need} more in this ${where}, and ${res.need === 1 ? 'it has' : 'they have'} to be upper-division (numbered 100 or higher).`
        : upNeed > 0 ? `You need ${res.need} more in this ${where}; at least ${upNeed} must be upper-division.`
          : `You need ${res.need} more in this ${where}.`;
      if (req.id === 'region' && !$('region').value) p.textContent += ` Showing ${res.chosen.region.name} because you're closest to it; pick your region in step 1 (or a tab above) to lock it in.`;
      body.appendChild(p);
    }
    const all = candidates(res, pool, major);
    const big = all.length > 25;
    const filterRow = document.createElement('div');
    filterRow.className = 'filter-row';
    if (big) {
      filterRow.innerHTML = `<input type="text" placeholder="Filter by subject, class, or professor (e.g. HIUS)" style="max-width:340px;margin:0" value="${esc(ui.q)}">` +
        `<label><input type="checkbox" ${ui.level === 'upper' ? 'checked' : ''}> Upper-division only</label>`;
      body.appendChild(filterRow);
    }
    const holder = document.createElement('div');
    body.appendChild(holder);

    const draw = () => {
      let codes = all;
      if (ui.level === 'upper') codes = codes.filter(isUpper);
      const q = ui.q.trim().toLowerCase();
      let out = '';
      const section = (list) => {
        let { rows, older, without, hidden } = gradeRows(list);
        if (q) {
          const hit = (r) => `${r.code} ${state.titles[r.code] || ''} ${r.p}`.toLowerCase().includes(q);
          rows = rows.filter(hit);
          older = older.filter(hit);
          without = without.filter((c) => `${c} ${state.titles[c] || ''}`.toLowerCase().includes(q));
        }
        const limit = ui.all ? rows.length : 10;
        let h = tableHTML(rows, limit);
        if (rows.length > limit) h += `<div class="actions"><button class="link" data-more>Show all ${rows.length} class and professor pairs</button></div>`;
        else if (ui.all && rows.length > 10) h += `<div class="actions"><button class="link" data-more>Show top 10 only</button></div>`;
        if (hidden) h += `<p class="nodata avoid-note">Hiding ${hidden} row${hidden === 1 ? '' : 's'} for professors on your avoid list.</p>`;
        if (older.length) {
          const nOld = new Set(older.map((r) => r.code)).size;
          h += `<p class="nodata">${nOld} more class${nOld === 1 ? '' : 'es'} only ${nOld === 1 ? 'has' : 'have'} grade data from before ${$('since').value || 'the chosen year'}. `
            + `They may not be offered often, and those professors may have left, so check the Schedule of Classes:</p>`
            + tableHTML(older, ui.all ? older.length : 5);
        }
        if (without.length) {
          const shown = without.slice(0, 40);
          h += `<p class="nodata">Also count, but have no grade data in the Registrar files (usually seminars, Pass/No Pass classes, sections under 10 students, summer-only, or new classes): ${shown.map((c) => `<span class="chip" title="${esc(state.titles[c] || '')}">${esc(c)}</span>`).join('')}${without.length > shown.length ? ` and ${without.length - shown.length} more` : ''}</p>`;
        }
        return h;
      };
      if (req.type === 'all') {
        for (const code of codes) out += `<h4>${esc(code)} ${esc(state.titles[code] ? '· ' + state.titles[code] : '')}${courseAverage(code)}</h4>` + section([code]);
      } else {
        out = section(codes);
      }
      holder.innerHTML = out;
      holder.querySelectorAll('[data-more]').forEach((b) => (b.onclick = () => { ui.all = !ui.all; draw(); }));
    };
    if (big) {
      filterRow.querySelector('input[type=text]').oninput = (e) => { ui.q = e.target.value; draw(); };
      const box = filterRow.querySelector('input[type=checkbox]');
      if (box) box.onchange = () => { ui.level = box.checked ? 'upper' : 'any'; ui.levelSet = true; draw(); };
    }
    draw();
  }
  container.appendChild(el);
}

function render() {
  const t = state.transcript;
  if (!t || !state.reqs) return;
  const major = state.reqs.majors.find((m) => m.id === $('major').value);
  const minor = state.reqs.minors.find((m) => m.id === $('minor').value) || null;
  const college = state.reqs.colleges.find((c) => c.id === $('college').value);
  if (!major || !college) {
    $('results').hidden = true;
    $('error').textContent = `Pick your ${!major && !college ? 'major and college' : !major ? 'major' : 'college'} in step 1 first.`;
    $('error').hidden = false;
    return;
  }
  $('error').hidden = true;
  rowStore.clear();
  const pool = buildPool(t, $('extra').value);
  state.have = t.source === 'none' && !pool.length ? null : new Set(pool.filter((c) => c.status !== 'fail').flatMap((c) => [c.code, stripR(c.code)]));
  const res = evaluate(major, minor, college, t, pool);

  $('results').hidden = false;
  saveProgress();
  $('majorName').textContent = major.name;
  $('collegeName').textContent = college.name;
  $('minorBlock').hidden = !minor;
  if (minor) $('minorName').textContent = minor.name;

  const notices = [];
  if (!t.courses.length && t.source !== 'none') notices.push(t.source === 'tss'
    ? 'No classes were found in the pasted text. On the TSS Academic History page, use "By Quarter", select the whole page (Cmd+A or Ctrl+A), copy, and paste it again.'
    : 'No classes were found in this PDF. Make sure it is the Academic History PDF from TritonLink.');
  if (major.generic) {
    notices.push(`A full checklist for ${major.name} isn't built yet. The major section ranks professors by the average grade they've given in ${major.subjects.join(', ') || 'your department'} and counts your upper-division courses there. Your GE, minor and university requirements are checked in full.`);
  }
  if (t.major && !new RegExp(major.transcriptMatch, 'i').test(t.major)) {
    notices.push(`Your transcript lists your major as "${t.major}". This plan checks you against ${major.name}, as selected above. If you have not officially declared it, the department has to approve the change.`);
  }
  if (t.college && !new RegExp(college.transcriptMatch, 'i').test(t.college)) {
    notices.push(`Your transcript lists your college as "${t.college}", which differs from the college selected above.`);
  }
  if ((t.ap || []).length && !(college.apChart || []).length) {
    notices.push(`AP exams that map to a course here (like AP Chemistry to CHEM 4) are counted as that course. ${college.name}'s AP chart for other exams isn't loaded yet, so use "Mark as done" for any GE your AP scores cleared.`);
  }
  if ((t.ap || []).length && college.apNote) notices.push(college.apNote);
  (college.notes || []).forEach((n) => notices.push(n));
  (major.notes || []).forEach((n) => notices.push(n));
  $('notices').innerHTML = notices.map((n) => `<div class="notice">${esc(n)}</div>`).join('');

  const counted = (list) => list.filter((r) => !r.isUnits && !r.info);
  const left = (list) => counted(list).reduce((s, r) => s + Math.max(0, r.need), 0);
  const total = (list) => counted(list).reduce((s, r) => s + r.count, 0);
  const units = res.univ.find((r) => r.req.type === 'units');
  const upper = res.univ.find((r) => r.req.type === 'upperUnits');
  const stat = (num, lbl, frac) => `<div class="stat"><div class="num">${num}</div><div class="lbl">${lbl}</div>${frac == null ? '' : `<div class="bar"><i style="width:${Math.min(100, Math.max(0, frac) * 100)}%"></i></div>`}</div>`;
  const majorList = [...res.major, ...res.minor];
  const geList = [...res.ge, ...res.univ];
  $('summary').innerHTML =
    stat(`${left(majorList)} <small>of ${total(majorList)}</small>`, minor ? 'major and minor classes left' : 'major classes left', 1 - left(majorList) / (total(majorList) || 1)) +
    stat(`${left(geList)} <small>of ${total(geList)}</small>`, 'GE and university requirements left', 1 - left(geList) / (total(geList) || 1)) +
    stat(`${units.have} <small>/ ${units.count}</small>`, 'total units', units.have / units.count) +
    stat(`${upper.have} <small>/ ${upper.count}</small>`, 'upper-division units', upper.have / upper.count);

  for (const [id, list] of [['majorReqs', res.major], ['minorReqs', res.minor], ['geReqs', res.ge], ['univReqs', res.univ]]) {
    $(id).innerHTML = '';
    list.forEach((r) => renderReq(r, pool, $(id), major));
  }

  const rows = pool.map((c) => `<tr><td>${esc(c.term)}</td><td><b>${esc(c.code)}</b></td><td>${esc(c.title)}</td><td class="num">${c.units ? c.units.toFixed(1) : ''}</td><td>${c.status === 'ip' ? 'in progress' : esc(c.grade)}</td><td>${c.usedFor.length ? c.usedFor.map((u) => `<span class="chip">${esc(u)}</span>`).join('') : '<span class="chip">elective units</span>'}</td></tr>`);
  for (const tr of t.transfers) {
    rows.push(`<tr><td>${esc(tr.term)}</td><td><b>${esc(tr.subj)} ${esc(tr.num)}</b></td><td>${esc(tr.title)}${tr.approx ? ' (≈ ' + esc(tr.approx) + ')' : ''}</td><td class="num">${tr.units.toFixed(1)}</td><td>${esc(tr.grade)}</td><td><span class="chip">transfer / AP credit</span></td></tr>`);
  }
  for (const a of t.ap || []) {
    if (t.source !== 'tss') break;
    rows.push(`<tr><td>AP</td><td><b>AP ${esc(a.exam)}</b></td><td>Score ${esc(a.score)}${a.course ? ' (≈ ' + esc(a.course) + ')' : ''}</td><td class="num"></td><td>TR</td><td><span class="chip">AP credit</span></td></tr>`);
  }
  if (!rows.length) {
    $('transcript').innerHTML = '<p class="empty">No classes yet. Paste your Academic History in step 2, or type classes into "Classes you\'re taking now or plan to take", and they\'ll show here with what each one counts toward.</p>';
    return;
  }
  $('transcript').innerHTML = `<div class="tbl-wrap"><table><thead><tr><th>Term</th><th>Class</th><th>Title</th><th class="num">Units</th><th>Grade</th><th>Counted toward</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` +
    (t.events.length ? `<p class="note" style="color:var(--muted);font-size:13px;margin:12px 0 0">Academic events: ${t.events.map(esc).join('; ')}</p>` : '');
}

// ------------------------------------------------------------ setup

async function loadFile(file) {
  $('error').hidden = true;
  try {
    const lines = await pdfLines(file);
    state.transcript = parseTranscript(lines);
    state.transcript.lines = lines;
    $('fileName').textContent = `${file.name}: ${state.transcript.courses.length} classes and ${state.transcript.transfers.length} transfer or AP rows read`;
    pickFromTranscript(state.transcript);
    render();
  } catch (e) {
    console.error(e);
    $('error').textContent = 'That file could not be read as a PDF. Download your Academic History from TritonLink as a PDF and try again.';
    $('error').hidden = false;
  }
}

/** Fill in step 1 from the transcript when the student hasn't picked yet. */
function pickFromTranscript(t) {
  if (!$('college').value) {
    const c = state.reqs.colleges.find((x) => t.college && new RegExp(x.transcriptMatch, 'i').test(t.college));
    if (c) $('college').value = c.id;
  }
  if (!$('major').value) {
    // most specific match wins ("Political Science/Public Law" over "Political Science"); full checklists first
    const m = state.reqs.majors.filter((x) => t.major && x.transcriptMatch && new RegExp(x.transcriptMatch, 'i').test(t.major))
      .sort((x, y) => (!!x.generic - !!y.generic) || y.transcriptMatch.length - x.transcriptMatch.length)[0];
    if (m) $('major').value = m.id;
  }
  saveChoices();
}

function loadTSS(text) {
  $('error').hidden = true;
  const t = parseTSS(text);
  if (!t.courses.length && !t.ap.length) {
    $('error').textContent = 'No classes were found in that text. On the TSS Academic History page, choose "By Quarter", press Cmd+A (Mac) or Ctrl+A (Windows) to select the whole page, copy, and paste here.';
    $('error').hidden = false;
    return;
  }
  state.transcript = t;
  pickFromTranscript(t);
  const terms = new Set(t.courses.map((c) => c.term)).size;
  $('pasteStatus').textContent = `Read ${t.courses.length} classes across ${terms} quarters` +
    (t.ap.length ? ` and ${t.ap.length} AP exams` : t.apUnits ? `, plus ${t.apUnits} AP units (paste the External Work "Detail" view to count each exam)` : '') + '.';
  render();
}

// ---- progress saved in this browser only (localStorage); nothing is sent anywhere
const PROGRESS_KEY = 'planner.progress';
function saveProgress() {
  if (!state.transcript) return;
  const { lines, ...t } = state.transcript; // the raw PDF text isn't needed again
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify({ v: 1, saved: Date.now(), transcript: t, extra: $('extra').value, status: $('pasteStatus').textContent || $('fileName').textContent }));
  } catch (e) { /* storage full or blocked: keep working without saving */ }
}
function restoreProgress() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PROGRESS_KEY) || 'null'); } catch (e) { p = null; }
  if (!p || !p.transcript) return false;
  state.transcript = p.transcript;
  $('extra').value = p.extra || '';
  const when = new Date(p.saved).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  $('pasteStatus').textContent = `Restored what you entered on ${when}. ${p.status || ''}`.trim();
  return true;
}
function clearMyData() {
  for (const k of Object.keys(localStorage)) if (k.startsWith('planner.')) localStorage.removeItem(k);
  for (const k of Object.keys(marks)) delete marks[k];
  avoid.names.clear();
  avoid.hide = false;
  drawAvoid();
  drawFind();
  state.transcript = null;
  state.have = null;
  state.ui = {};
  $('region').value = '';
  $('paste').value = '';
  $('extra').value = '';
  $('pasteStatus').textContent = 'Cleared. Nothing from you is stored in this browser now.';
  $('fileName').textContent = '';
  $('results').hidden = true;
}

function showEmptyPlan(msg) {
  state.transcript = { college: '', major: '', courses: [], transfers: [], events: [], ap: [], source: 'none' };
  $('pasteStatus').textContent = msg;
  render();
}

// ---- share link: only the choices in step 1 and the typed classes go in the URL, never the Academic History
function shareURL() {
  const p = new URLSearchParams();
  if ($('major').value) p.set('major', $('major').value);
  if ($('minor').value) p.set('minor', $('minor').value);
  if ($('college').value) p.set('college', $('college').value);
  if (!$('regionField').hidden && $('region').value) p.set('region', $('region').value);
  const extra = $('extra').value.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).join(', ');
  if (extra) p.set('classes', extra);
  return `${location.origin}${location.pathname}#${p.toString()}`;
}
async function copyShareLink() {
  const url = shareURL();
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch (e) { ok = false; }
  $('shareMsg').innerHTML = ok
    ? 'Link copied. It has your major, minor, college and the classes you typed, never your Academic History.'
    : `Copy this link: <input class="share-url" readonly value="${esc(url)}">`;
  const box = $('shareMsg').querySelector('input');
  if (box) { box.focus(); box.select(); }
}
function applyShareHash() {
  if (!location.hash || location.hash.length < 2) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  let used = false;
  for (const id of ['major', 'minor', 'college']) {
    const v = p.get(id);
    if (v != null && [...$(id).options].some((o) => o.value === v)) { $(id).value = v; used = true; }
  }
  if (used) fillRegionPicker(p.get('region') || '');
  if (p.has('classes')) { $('extra').value = p.get('classes').slice(0, 400); used = true; }
  history.replaceState(null, '', location.pathname + location.search); // so a reload doesn't undo later changes
  if (used) saveChoices();
  return used;
}

function saveChoices() {
  localStorage.setItem('planner.choices', JSON.stringify({ major: $('major').value, minor: $('minor').value, college: $('college').value, region: $('region').value }));
}

// ERC's Regional Specialization: a step-1 picker that shows only for a college with a "region" requirement
function regionReq() {
  const college = state.reqs && state.reqs.colleges.find((c) => c.id === $('college').value);
  return college ? college.requirements.find((r) => r.id === 'region') : null;
}
function fillRegionPicker(want) {
  const req = regionReq();
  const sel = $('region');
  $('regionField').hidden = !req;
  if (!req) return;
  const keep = want ?? (sel.value || JSON.parse(localStorage.getItem('planner.choices') || '{}').region || '');
  sel.innerHTML = '<option value="">Not sure yet (show my closest)</option>' + req.regions.map((r) => `<option value="${esc(r.name)}">${esc(r.name)}</option>`).join('');
  sel.value = req.regions.some((r) => r.name === keep) ? keep : '';
  enhanceSelect(sel);
}
function syncRegionPick(req, name) {
  if (req.id !== 'region') return;
  $('region').value = name;
  saveChoices();
}

// ------------------------------------------------------------ class search (every class in the data)
const squash = (x) => String(x).toUpperCase().replace(/[^A-Z0-9]/g, '');
let findIndex = null;
function buildFindIndex() {
  findIndex = Object.keys(state.grades).map((code) => ({
    code, key: squash(code), text: `${code} ${state.titles[code] || ''} ${(state.grades[code] || []).map((r) => r.p).join(' ')}`.toLowerCase(),
  }));
}
function findClasses(q) {
  const key = squash(q);
  const words = q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!key) return [];
  const m = /^([A-Z]+)(\d+)([A-Z]*)$/.exec(key);
  const scored = [];
  for (const c of findIndex) {
    let score = 0;
    if (c.key === key) score = 100;                                      // exact: POLI111B
    else if (m && c.key.startsWith(key) && !/^\d/.test(c.key.slice(key.length))) score = 90; // POLI111 -> 111A, 111B
    else if (m && c.key.startsWith(key)) score = 50;                     // POLI11 -> 110-119
    else if (words.every((w) => c.text.includes(w))) score = 20;         // title or professor words
    if (score) scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score || a.c.code.localeCompare(b.c.code, undefined, { numeric: true }));
  // a course-code search ("poli 111") shouldn't also list classes whose titles happen to contain those words
  const best = scored.length ? scored[0].score : 0;
  return scored.filter((x) => best < 50 || x.score >= 50).map((x) => x.c.code);
}
const findUi = { all: false };
function drawFind() {
  const q = $('findQ').value.trim();
  const out = $('findOut');
  if (q.length < 2) { out.innerHTML = ''; return; }
  const codes = findClasses(q);
  if (!codes.length) { out.innerHTML = '<p class="empty">No class in the grade data matches that. Classes that only ran with fewer than 10 students, or only in summer, aren\'t in the data.</p>'; return; }
  const shownCodes = codes.slice(0, findUi.all ? 60 : 8);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const profHit = (r) => words.every((w) => `${r.code} ${state.titles[r.code] || ''} ${r.p}`.toLowerCase().includes(w));
  let rows = [];
  for (const code of shownCodes) {
    let list = (state.grades[code] || []).map((r) => ({ code, ...r }));
    // a search by professor name shows only that professor's rows
    if (list.some(profHit) && !list.every(profHit) && !squash(code).startsWith(squash(q).slice(0, 3))) list = list.filter(profHit);
    rows.push(...list.sort((a, b) => isAvoided(a.p) - isAvoided(b.p) || isRecent(b) - isRecent(a) || b.g - a.g));
  }
  const more = codes.length > shownCodes.length;
  out.innerHTML = `<p class="find-sum">${codes.length} class${codes.length === 1 ? '' : 'es'} match. Professors who taught since ${esc(recentLabel())} come first; click a row for details.</p>`
    + tableHTML(rows, rows.length)
    + (more || findUi.all ? `<div class="actions"><button class="link" data-findmore>${findUi.all ? 'Show fewer' : `Show more (${codes.length} classes)`}</button></div>` : '');
  const b = out.querySelector('[data-findmore]');
  if (b) b.onclick = () => { findUi.all = !findUi.all; drawFind(); };
}

// ------------------------------------------------------------ professors to avoid (private, this browser only)
let profIndex = [];
function buildProfIndex() {
  const by = new Map();
  for (const [code, list] of Object.entries(state.grades)) {
    for (const r of list) {
      let e = by.get(r.p);
      if (!e) { e = { p: r.p, key: r.p.toLowerCase().replace(/[^a-z ]/g, ' '), codes: [], last: 0 }; by.set(r.p, e); }
      e.codes.push(code);
      e.last = Math.max(e.last, termKey(r.l));
    }
  }
  profIndex = [...by.values()];
}
function findProfs(q) {
  const words = q.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const starts = (e) => e.key.split(/\s+/).some((w) => w.startsWith(words[0]));
  return profIndex.filter((e) => words.every((w) => e.key.split(/\s+/).some((x) => x.startsWith(w))))
    .sort((a, b) => starts(b) - starts(a) || b.last - a.last || a.p.localeCompare(b.p))
    .slice(0, 8);
}
const avoidUi = { sug: [], active: -1 };
function refreshAfterAvoid() {
  drawAvoid();
  drawFind();
  if (state.transcript && !$('results').hidden) render();
}
function addAvoid(name) {
  if (!name || isAvoided(name)) { $('avoidMsg').textContent = name ? `${name} is already on your list.` : ''; return; }
  avoid.names.add(name);
  saveAvoid();
  $('avoidQ').value = '';
  closeAvoidSug();
  $('avoidMsg').textContent = `Added ${name}. Saved in this browser only.`;
  refreshAfterAvoid();
}
function removeAvoid(name) {
  avoid.names.delete(name);
  saveAvoid();
  $('avoidMsg').textContent = `Removed ${name}.`;
  refreshAfterAvoid();
}
function closeAvoidSug() {
  avoidUi.sug = []; avoidUi.active = -1;
  $('avoidSug').hidden = true; $('avoidSug').innerHTML = '';
  $('avoidQ').setAttribute('aria-expanded', 'false');
  $('avoidQ').removeAttribute('aria-activedescendant');
}
function drawAvoidSug() {
  const q = $('avoidQ').value.trim();
  if (q.length < 2) { closeAvoidSug(); return; }
  avoidUi.sug = findProfs(q);
  if (avoidUi.active >= avoidUi.sug.length) avoidUi.active = avoidUi.sug.length - 1;
  const box = $('avoidSug');
  box.innerHTML = avoidUi.sug.length ? avoidUi.sug.map((e, i) => {
    const codes = [...new Set(e.codes)];
    return `<li id="avoidOpt${i}" role="option" data-i="${i}" aria-selected="${i === avoidUi.active}" class="${i === avoidUi.active ? 'on' : ''}${isAvoided(e.p) ? ' already' : ''}">`
      + `<b>${esc(e.p)}</b><small>${esc(codes.slice(0, 3).join(', '))}${codes.length > 3 ? ` +${codes.length - 3} more` : ''} · last ${esc(termName(e.last ? labelOf(e.last) : ''))}${isAvoided(e.p) ? ' · already on your list' : ''}</small></li>`;
  }).join('') : '<li class="none" role="option" aria-disabled="true">No professor by that name in the grade data</li>';
  box.hidden = false;
  $('avoidQ').setAttribute('aria-expanded', 'true');
  if (avoidUi.active >= 0) $('avoidQ').setAttribute('aria-activedescendant', `avoidOpt${avoidUi.active}`);
  else $('avoidQ').removeAttribute('aria-activedescendant');
}
const labelOf = (k) => `${{ 1: 'WI', 2: 'SP', 3: 'S1', 4: 'FA' }[k % 10] || 'FA'}${String(Math.floor(k / 10) % 100).padStart(2, '0')}`;
function submitAvoid() {
  const q = $('avoidQ').value.trim();
  if (!q) { $('avoidMsg').textContent = 'Type a professor\'s name first.'; return; }
  const list = avoidUi.sug.length ? avoidUi.sug : findProfs(q);
  const pick = avoidUi.active >= 0 ? list[avoidUi.active] : list.length === 1 ? list[0]
    : list.find((e) => e.p.toLowerCase() === q.toLowerCase());
  if (pick) addAvoid(pick.p);
  else $('avoidMsg').textContent = list.length ? 'More than one professor matches. Pick one from the list.' : 'No professor by that name in the grade data. Check the spelling.';
}
function drawAvoid() {
  const names = [...avoid.names].sort((a, b) => a.localeCompare(b));
  $('avoidList').innerHTML = names.length
    ? names.map((n) => `<li><span>${esc(n)}</span><button type="button" data-unavoid="${esc(n)}" aria-label="Remove ${esc(n)} from your avoid list" title="Remove">✕</button></li>`).join('')
    : '<li class="none">No one on your list yet.</li>';
  $('avoidHide').checked = avoid.hide;
  $('avoidHide').parentElement.hidden = !names.length;
}
function initAvoid() {
  buildProfIndex();
  const q = $('avoidQ');
  q.addEventListener('input', () => { avoidUi.active = -1; $('avoidMsg').textContent = ''; drawAvoidSug(); });
  q.addEventListener('keydown', (e) => {
    const n = avoidUi.sug.length;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); avoidUi.active = (avoidUi.active + 1) % n; drawAvoidSug(); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); avoidUi.active = (avoidUi.active - 1 + n) % n; drawAvoidSug(); }
    else if (e.key === 'Enter') { e.preventDefault(); submitAvoid(); }
    else if (e.key === 'Escape') closeAvoidSug();
  });
  q.addEventListener('blur', () => setTimeout(closeAvoidSug, 150));
  $('avoidSug').addEventListener('mousedown', (e) => e.preventDefault()); // keep focus so the tap registers
  $('avoidSug').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) addAvoid(avoidUi.sug[+li.dataset.i].p);
  });
  $('avoidAdd').onclick = submitAvoid;
  $('avoidList').addEventListener('click', (e) => { const b = e.target.closest('[data-unavoid]'); if (b) removeAvoid(b.dataset.unavoid); });
  $('avoidHide').onchange = () => { avoid.hide = $('avoidHide').checked; saveAvoid(); refreshAfterAvoid(); };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-avoid]');
    if (!b) return;
    const name = b.dataset.avoid;
    if (isAvoided(name)) removeAvoid(name); else addAvoid(name);
  });
  drawAvoid();
}

async function init() {
  const [reqs, grades, prereqs] = await Promise.all([
    fetch('data/requirements.json?v=01f12c62').then((r) => r.json()),
    fetch('data/grades.json?v=01f12c62').then((r) => r.json()),
    fetch('data/prereqs.json?v=01f12c62').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  state.prereqs = prereqs;
  state.reqs = reqs;
  state.grades = grades.grades;
  state.titles = grades.titles;
  buildFindIndex();
  initAvoid();
  let findTimer;
  $('findQ').addEventListener('input', () => { clearTimeout(findTimer); findUi.all = false; findTimer = setTimeout(drawFind, 120); });
  $('usualLbl').textContent = `in ${SEASON_NAME[nextSeason()]}`;
  $('usualLbl').parentElement.title += ` Based on ${pastSameSeason().join(', ')}.`;
  [...reqs.majors, ...reqs.minors, ...reqs.colleges].forEach((x) => x.requirements.forEach(indexReq));
  reqs.university.forEach(indexReq);

  const byName = (a, b) => a.name.localeCompare(b.name);
  const opt = (m) => `<option value="${m.id}">${esc(m.name)}</option>`;
  const full = reqs.majors.filter((m) => !m.generic).sort(byName);
  const generic = reqs.majors.filter((m) => m.generic).sort(byName);
  $('major').innerHTML = '<option value="">Pick your major</option>' + `<optgroup label="Full checklist">${full.map(opt).join('')}</optgroup>` +
    `<optgroup label="All other majors (department ranking)">${generic.map(opt).join('')}</optgroup>`;
  $('minor').innerHTML = '<option value="">No minor</option>' + [...reqs.minors].sort(byName).map(opt).join('');
  $('college').innerHTML = '<option value="">Pick your college</option>' + reqs.colleges.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const saved = JSON.parse(localStorage.getItem('planner.choices') || '{}');
  for (const id of ['major', 'minor', 'college']) if (saved[id] != null && [...$(id).options].some((o) => o.value === saved[id])) $(id).value = saved[id];
  fillRegionPicker();
  enhanceAll();

  const drop = $('drop');
  drop.onclick = () => $('file').click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } };
  $('file').onchange = (e) => e.target.files[0] && loadFile(e.target.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); };
  $('paste').addEventListener('paste', () => setTimeout(() => loadTSS($('paste').value), 0));
  $('goBtn').onclick = () => {
    const text = $('paste').value.trim();
    if (text) loadTSS(text);
    else if (state.transcript) render();
    else showEmptyPlan('Showing every requirement with no classes counted yet. Add your classes in step 2 to see only what you still need.');
    if (!$('results').hidden) $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('shareBtn').onclick = copyShareLink;
  for (const id of ['major', 'minor', 'college']) $(id).onchange = () => { if (id === 'college') fillRegionPicker(); saveChoices(); render(); };
  $('region').onchange = () => { if (state.ui.region) delete state.ui.region.region; saveChoices(); render(); };
  for (const id of ['since', 'minN', 'onlyOffered', 'onlyUsual']) $(id).onchange = render;
  const syncOffer = () => {
    $('onlyOfferedWrap').hidden = !hasOfferings();
    $('offTermLbl').textContent = offeredTerm();
    if (state.transcript) render();
  };
  if (SCHEDULE_ON) sched.initSchedule({
    onChange: syncOffer,
    titleOf: (code) => state.titles[code] || '',
    gradeLookup: (code, instructor) => {
      if (!instructor) return null;
      const row = (state.grades[code] || []).find((r) => teachesName(r.p, instructor));
      return row ? row.g : null;
    },
  });
  syncOffer();
  $('extra').oninput = render;
  $('clearBtn').onclick = clearMyData;
  $('privacyBtn').onclick = () => $('privacy').showModal();
  $('privacy').addEventListener('click', (e) => { if (e.target === $('privacy')) $('privacy').close(); }); // click outside closes
  const restored = restoreProgress();
  const shared = applyShareHash();
  if (restored) render();
  else if (shared) showEmptyPlan('Opened a shared plan. Add your own classes in step 2 to see what you still need.');
  window.__planner = { state, loadFile, loadTSS, parseTranscript, parseTSS, shareURL };
}

init();
