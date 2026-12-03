// Bid planner: a plan of which days you want to work and which days off you
// want, laid out Sunday-Saturday for a bid month that does not match the
// calendar month. It cannot see seniority or what other bidders ask for, so it
// does not predict an award. Marks are kept on this device only.
//
// The pure logic (grid, tap cycle, counts, work runs) lives in PlannerLogic so
// it can be tested without a browser; the UI wiring is at the bottom.
(function (root) {
  'use strict';

  var BUF = 5;                 // carry-over days shown before and after the bid month
  var MAX_CELLS = 49;          // 7 week rows
  var BASE_DAYS_OFF = 13;      // UPA 23-D-2-a minimum; fly days are added on top
  var MAX_BASE_DAYS_OFF = 31;  // the planner lets you raise your days off up to this
  var MAX_WORK_RUN = 6;        // UPA 23-D-3
  var MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var LABEL = { w: 'Work', o: 'Off', h: 'HO' };
  var ARIA = { w: ' work', o: ' day off', h: ' HO, holiday off' };
  var NEXT_HO = { w: 'o', o: 'h', h: null };
  var NEXT_NOHO = { w: 'o', o: null };

  function parseDate(s) {
    var a = String(s).split('-');
    return new Date(+a[0], +a[1] - 1, +a[2]);
  }
  function key(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function label(d) { return MN[d.getMonth()] + ' ' + d.getDate(); }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }

  // Thanksgiving, Christmas and New Year's Day: the three days I/Es cannot be
  // assigned and that sit on top of the minimum days off (UPA 23-D-5).
  function isHoliday(d) {
    var m = d.getMonth(), dd = d.getDate();
    return (m === 11 && dd === 25) || (m === 0 && dd === 1) ||
      (m === 10 && d.getDay() === 4 && dd >= 22 && dd <= 28);
  }

  // The other four United Holidays in UPA 2-GG. They get a dot on the calendar but
  // are not treated as free days off, because the contract text only ties that
  // rule to Thanksgiving, Christmas and New Year's Day (23-D-5).
  function easter(y) {
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4,
      f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3),
      h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
      l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
      mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, mo - 1, da);
  }
  function isOtherHoliday(d) {
    var m = d.getMonth(), dd = d.getDate(), dow = d.getDay();
    if (m === 6 && dd === 4) return true;                              // Fourth of July
    if (m === 4 && dow === 1 && dd > 24) return true;                  // Memorial Day: last Monday of May
    if (m === 8 && dow === 1 && dd <= 7) return true;                  // Labor Day: first Monday of September
    var e = easter(d.getFullYear());
    return m === e.getMonth() && dd === e.getDate();                   // Easter Sunday
  }
  function isAnyHoliday(d) { return isHoliday(d) || isOtherHoliday(d); }

  // Returns { cells, start, end } or { error }. Each cell: { date, inMonth, editable }.
  function buildGrid(startStr, endStr) {
    if (!startStr || !endStr) return { error: 'Enter both dates.' };
    var start = parseDate(startStr), end = parseDate(endStr);
    if (isNaN(start) || isNaN(end)) return { error: 'Enter both dates.' };
    if (end < start) return { error: 'The end date is before the start date.' };
    var bufStart = addDays(start, -BUF), bufEnd = addDays(end, BUF);
    var gridStart = addDays(bufStart, -bufStart.getDay());
    var gridEnd = addDays(bufEnd, 6 - bufEnd.getDay());
    var n = Math.round((gridEnd - gridStart) / 86400000) + 1;
    if (n > MAX_CELLS) return { error: 'That period is too long to show (7 week rows at most).' };
    var cells = [];
    for (var i = 0; i < n; i++) {
      var d = addDays(gridStart, i);
      cells.push({ date: d, inMonth: d >= start && d <= end, editable: d >= bufStart && d <= bufEnd });
    }
    return { cells: cells, start: start, end: end };
  }

  // Tap cycle: unmarked -> Work -> Off -> HO -> unmarked. Carry-over days skip
  // HO unless the date is a holiday. A day that is only showing as Work because
  // of the auto-fill (implied) goes straight to Off on the first tap.
  function nextMark(current, cell, implied) {
    var allowHo = cell.inMonth || isHoliday(cell.date);
    if (current === undefined || current === null) return implied ? 'o' : 'w';
    return (allowHo ? NEXT_HO : NEXT_NOHO)[current] || null;
  }

  // Counts cover the bid month only. Work runs also use the carry-over days so
  // a run that crosses the edge of the month is still caught.
  // Days off you can bid: 13 or more, up to 31. Anything else falls back into range.
  function clampBase(v) {
    var n = Math.round(+v);
    if (!isFinite(n)) return BASE_DAYS_OFF;
    return Math.min(MAX_BASE_DAYS_OFF, Math.max(BASE_DAYS_OFF, n));
  }

  // autoWork (default true): once the Off days you have marked reach the goal,
  // the unmarked days inside the bid month count as Work. They are not stored as
  // marks, so removing an Off day brings them back to unmarked.
  // rd1Keys (optional): dates that are pre-assigned RD1 days off. They count as
  // Off in every plan and cannot be changed from a plan.
  function summarize(grid, marks, flyDays, baseDays, autoWork, rd1Keys) {
    rd1Keys = rd1Keys || {};
    if (Object.keys(rd1Keys).length) {
      var eff = {};
      Object.keys(marks).forEach(function (k) { eff[k] = marks[k]; });
      Object.keys(rd1Keys).forEach(function (k) { eff[k] = rd1Keys[k] === 'free' ? 'h' : 'o'; });
      marks = eff;
    }
    var fly = Math.max(0, Math.round(+flyDays || 0));
    var base = clampBase(baseDays === undefined ? BASE_DAYS_OFF : baseDays);
    var goal = base + fly;
    var off = 0, ho = 0, work = 0, unmarked = 0, inMonthDays = 0, rd1 = 0;
    grid.cells.forEach(function (c) {
      if (c.inMonth && marks[key(c.date)] === 'o') off++;
      if (c.inMonth && rd1Keys[key(c.date)] === true) rd1++;
    });
    var autoOn = autoWork === undefined ? true : !!autoWork;
    var autoFilled = autoOn && off >= goal;
    var implied = {};
    grid.cells.forEach(function (c) {
      if (!c.inMonth) return;
      inMonthDays++;
      var k = key(c.date), m = marks[k];
      if (!m && autoFilled) { implied[k] = true; m = 'w'; }
      if (m === 'w') work++; else if (m === 'h') ho++; else if (m !== 'o') unmarked++;
    });
    var runs = [], run = [], longest = 0, flagged = {};
    function endRun() {
      if (run.length > MAX_WORK_RUN) {
        run.forEach(function (c) { flagged[key(c.date)] = true; });
        runs.push({ length: run.length, from: run[0], to: run[run.length - 1] });
      }
      if (run.length > longest) longest = run.length;
      run = [];
    }
    grid.cells.filter(function (c) { return c.editable; }).forEach(function (c) {
      var k = key(c.date);
      if (marks[k] === 'w' || implied[k]) run.push(c); else endRun();
    });
    endRun();
    var notes = runs.map(function (r) {
      var t = 'A run of ' + r.length + ' work days (' + label(r.from.date) + ' to ' + label(r.to.date) +
        ') is over the 6-day limit unless you waive it in bidding (UPA 23-D-3).';
      if (!r.from.inMonth) t += ' It starts in the previous bid month.';
      else if (!r.to.inMonth) t += ' It continues into the next bid month.';
      return t;
    });
    if (unmarked === 0 && off < goal) {
      notes.push('Only ' + off + ' days off marked against a goal of ' + goal +
        '. The contract minimum is 13 per bid period (UPA 23-D-2-a).');
    }
    return {
      fly: fly, base: base, goal: goal, off: off, rd1: rd1, ho: ho, work: work, unmarked: unmarked,
      inMonthDays: inMonthDays, needed: Math.max(0, goal - off), totalWithHo: off + ho,
      longestRun: longest, flaggedRun: flagged, notes: notes, implied: implied, autoFilled: autoFilled
    };
  }

  // ---- Pre-fill from an imported schedule -------------------------------
  // The importer records which codes appeared on each day. A day with any real
  // work code is Work; HO/HOL alone is HO; every other day-off code (RDO, RD1,
  // VDO, SD1, vacation, and the LCN/FLIGHT "I was flying" days) is Off.
  var HO_CODES = { HO: 1, HOL: 1 };
  var OFF_CODES = { RDO: 1, RD1: 1, VDO: 1, SD1: 1, VACATION: 1, LCN: 1, FLIGHT: 1 };

  function marksFromDayCodes(dayCodes) {
    var out = {};
    Object.keys(dayCodes || {}).forEach(function (k) {
      var codes = dayCodes[k] || [];
      if (!codes.length) return;
      var work = false, ho = false, off = false;
      codes.forEach(function (c) {
        var u = String(c).toUpperCase();
        if (HO_CODES[u]) ho = true; else if (OFF_CODES[u]) off = true; else work = true;
      });
      var a = k.split('-');
      out[key(new Date(+a[0], +a[1] - 1, +a[2]))] = work ? 'w' : (ho && !off ? 'h' : 'o');
    });
    return out;
  }

  // Cells outside the bid month (and not yet marked) that the import knows about.
  function importFillTargets(grid, marks, importedDays) {
    return grid.cells.filter(function (c) {
      var k = key(c.date);
      return !c.inMonth && c.editable && !marks[k] && importedDays[k];
    });
  }

  // ---- Bid deadlines (UPA 23-D-4) ----------------------------------------
  // SDO/RDO bidding opens no later than 0001 on the 22nd and closes 1600 on the
  // 26th of the month two months before the bid month; bid groups bidding opens
  // no later than 0001 on the 1st and closes 1600 on the 7th of the month before.
  // The bid month takes the name of the month its middle falls in (Dec 30 to
  // Jan 29 is January; Jan 30 to Mar 1 is February).
  function windowStatus(open, close, today) {
    var t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (t < open) return { state: 'upcoming', days: Math.round((open - t) / 86400000) };
    if (t > close) return { state: 'closed' };
    return { state: 'open' };
  }
  function bidWindows(startStr, endStr, today) {
    var s = parseDate(startStr), e = parseDate(endStr);
    if (isNaN(s) || isNaN(e) || e < s) return null;
    var mid = addDays(s, Math.round((e - s) / 86400000 / 2));
    var y = mid.getFullYear(), mo = mid.getMonth();
    var sdoOpen = new Date(y, mo - 2, 22), sdoClose = new Date(y, mo - 2, 26);
    var grpOpen = new Date(y, mo - 1, 1), grpClose = new Date(y, mo - 1, 7);
    var t = today || new Date();
    return {
      name: MN[mo] + ' ' + y,
      sdo: { open: sdoOpen, close: sdoClose, status: windowStatus(sdoOpen, sdoClose, t) },
      group: { open: grpOpen, close: grpClose, status: windowStatus(grpOpen, grpClose, t) }
    };
  }

  // ---- Imported-schedule storage -----------------------------------------
  // The planner reads a PDF on its own and keeps only a day-by-day work/off/HO
  // map under its own storage key. It never touches the importer's history,
  // calendar file or settings.
  var IMPORT_KEY = 'ua-planner-import-v1';
  function loadImported() {
    try {
      var raw = JSON.parse(localStorage.getItem(IMPORT_KEY) || 'null');
      if (raw && typeof raw === 'object' && raw.days && typeof raw.days === 'object') return raw;
    } catch (e) { /* ignore */ }
    return null;
  }
  // Later imports overwrite the same dates and leave other dates alone.
  function saveImported(dayCodes, from, to) {
    try {
      var prev = loadImported();
      var days = prev ? prev.days : {};
      var fresh = marksFromDayCodes(dayCodes);
      Object.keys(fresh).forEach(function (k) { days[k] = fresh[k]; });
      localStorage.setItem(IMPORT_KEY, JSON.stringify({ days: days, from: from || null, to: to || null }));
      return fresh;
    } catch (e) { return null; }
  }

  // Dates (editable cells only) covered by RD1 ranges [{from, to}]: true for an RD1
  // day, 'free' for Thanksgiving, Dec 25 or Jan 1 inside the range. A holiday in the
  // block is a day off but uses no RD1 and does not count toward the goal
  // (UPA 23-D-5), so it behaves like an HO day.
  function rd1KeysFor(grid, ranges) {
    var out = {};
    if (!grid || grid.error || !ranges) return out;
    var rs = ranges.map(function (r) { return { a: parseDate(r.from), b: parseDate(r.to) }; })
      .filter(function (r) { return !isNaN(r.a) && !isNaN(r.b) && r.b >= r.a; });
    grid.cells.forEach(function (c) {
      if (!c.editable) return;
      for (var i = 0; i < rs.length; i++) {
        if (c.date >= rs[i].a && c.date <= rs[i].b) { out[key(c.date)] = isHoliday(c.date) ? 'free' : true; return; }
      }
    });
    return out;
  }

  // ---- Plan vs awarded -----------------------------------------------------
  // planStatus(k) gives 'w' | 'o' | 'h' | null for each in-month day. awarded maps
  // date keys to 'w' | 'o' | 'h' from the schedule PDF. Days the plan left
  // unmarked, or the PDF has no data for, are not judged.
  function compareAwarded(grid, planStatus, awarded) {
    var r = { planned: 0, matched: 0, offGotWork: [], workGotOff: [], hoDiff: [], unplanned: 0, noData: 0 };
    grid.cells.forEach(function (c) {
      if (!c.inMonth) return;
      var k = key(c.date), want = planStatus(k), got = awarded[k];
      if (!want) { r.unplanned++; return; }
      if (!got) { r.noData++; return; }
      r.planned++;
      if (want === got) r.matched++;
      else if (want === 'o' && got === 'w') r.offGotWork.push(c.date);
      else if (want === 'w' && got === 'o') r.workGotOff.push(c.date);
      else r.hoDiff.push(c.date);
    });
    return r;
  }

  // ---- Bid deadline reminders (.ics) ----------------------------------------
  function icsText(t) { return String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n'); }
  function icsFold(line) {
    var out = [], rest = line;
    while (rest.length > 74) { out.push(rest.slice(0, 74)); rest = ' ' + rest.slice(74); }
    out.push(rest);
    return out.join('\r\n');
  }
  function p2(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()); }
  // Two events per window. Opens: an all-day event with a reminder at 0900 the
  // day before. Closes: 1600 Denver with reminders 1 day and 2 hours ahead.
  function reminderIcs(startStr, endStr, now) {
    var bw = bidWindows(startStr, endStr, now || new Date());
    if (!bw) return null;
    var stamp = (now || new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    var tag = startStr.replace(/-/g, '');
    var note = 'Contract times are the latest the window may open (UPA 23-D-4). Check the monthly IEBID newsletter for the published dates.';
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//UA Bid Planner//EN', 'CALSCALE:GREGORIAN',
      'X-WR-CALNAME:Bid deadlines ' + bw.name];
    function ev(uid, summary, build) {
      lines.push('BEGIN:VEVENT', 'UID:' + uid + '@ua-bid-planner', 'DTSTAMP:' + stamp, 'SUMMARY:' + icsText(summary));
      build();
      lines.push('DESCRIPTION:' + icsText(note), 'END:VEVENT');
    }
    function opens(id, name, d) {
      ev('bid-' + tag + '-' + id + '-open', name + ' opens', function () {
        lines.push('DTSTART;VALUE=DATE:' + ymd(d), 'DTEND;VALUE=DATE:' + ymd(addDays(d, 1)),
          'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(name + ' opens tomorrow'), 'TRIGGER:-PT15H', 'END:VALARM');
      });
    }
    function closes(id, name, d) {
      ev('bid-' + tag + '-' + id + '-close', name + ' closes 1600', function () {
        lines.push('DTSTART;TZID=America/Denver:' + ymd(d) + 'T160000', 'DTEND;TZID=America/Denver:' + ymd(d) + 'T163000',
          'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(name + ' closes tomorrow at 1600'), 'TRIGGER:-P1D', 'END:VALARM',
          'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(name + ' closes in 2 hours'), 'TRIGGER:-PT2H', 'END:VALARM');
      });
    }
    opens('sdo', 'SDO/RDO bidding (' + bw.name + ')', bw.sdo.open);
    closes('sdo', 'SDO/RDO bidding (' + bw.name + ')', bw.sdo.close);
    opens('grp', 'Bid groups bidding (' + bw.name + ')', bw.group.open);
    closes('grp', 'Bid groups bidding (' + bw.name + ')', bw.group.close);
    lines.push('END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }

  var PlannerLogic = {
    compareAwarded: compareAwarded, reminderIcs: reminderIcs,
    rd1KeysFor: rd1KeysFor,
    BUF: BUF, parseDate: parseDate, key: key, label: label, addDays: addDays,
    isHoliday: isHoliday, isOtherHoliday: isOtherHoliday, buildGrid: buildGrid, nextMark: nextMark, summarize: summarize, clampBase: clampBase,
    marksFromDayCodes: marksFromDayCodes, importFillTargets: importFillTargets,
    bidWindows: bidWindows, saveImported: saveImported,
    LABEL: LABEL, ARIA: ARIA, MN: MN
  };
  root.PlannerLogic = PlannerLogic;
  if (typeof module !== 'undefined' && module.exports) module.exports = PlannerLogic;

  // ---------------------------------------------------------------- UI
  if (typeof document === 'undefined') return;

  var STORE_V1 = 'ua-bid-planner-v1';
  var STORE_KEY = 'ua-bid-planner-v2';
  var DEFAULTS = { start: '2026-11-30', end: '2026-12-29', fly: 3, base: 13, auto: true };

  // state.plans holds every plan; `model` is the open plan's fields plus the
  // bid month and RD1 ranges, which every plan shares.
  var state = loadState();
  var model = {};
  var undoStacks = {};
  var undoStack = [];
  openPlan(state.cur);

  function cleanPlan(p, i) {
    p = p && typeof p === 'object' ? p : {};
    return {
      id: typeof p.id === 'string' ? p.id : 'p' + Date.now().toString(36) + i,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 40) : 'Plan ' + (i + 1),
      fly: isFinite(+p.fly) ? Math.max(0, Math.round(+p.fly)) : DEFAULTS.fly,
      base: clampBase(p.base === undefined ? DEFAULTS.base : p.base),
      auto: p.auto === undefined ? DEFAULTS.auto : !!p.auto,
      marks: p.marks && typeof p.marks === 'object' ? p.marks : {},
      star: !!p.star
    };
  }
  function cleanRanges(r) {
    return Array.isArray(r) ? r.filter(function (x) {
      return x && typeof x.from === 'string' && typeof x.to === 'string';
    }).map(function (x) { return { from: x.from, to: x.to }; }) : [];
  }
  function loadState() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { raw = null; }
    if (raw && typeof raw === 'object' && Array.isArray(raw.plans) && raw.plans.length) {
      var plans = raw.plans.map(cleanPlan);
      var startV2 = typeof raw.start === 'string' ? raw.start : DEFAULTS.start;
      var rd1m = {};
      if (raw.rd1m && typeof raw.rd1m === 'object') {
        Object.keys(raw.rd1m).forEach(function (k) { rd1m[k] = cleanRanges(raw.rd1m[k]); });
      } else if (Array.isArray(raw.rd1) && raw.rd1.length) {
        rd1m[startV2] = cleanRanges(raw.rd1);      // earlier version kept one shared list
      }
      return {
        start: startV2,
        end: typeof raw.end === 'string' ? raw.end : DEFAULTS.end,
        rd1m: rd1m, plans: plans,
        cur: Math.min(plans.length - 1, Math.max(0, Math.round(+raw.cur) || 0))
      };
    }
    var old = null;
    try { old = JSON.parse(localStorage.getItem(STORE_V1) || 'null'); } catch (e) { old = null; }
    old = old && typeof old === 'object' ? old : {};
    var first = cleanPlan(old, 0);
    first.name = 'Plan 1';
    return {
      start: typeof old.start === 'string' ? old.start : DEFAULTS.start,
      end: typeof old.end === 'string' ? old.end : DEFAULTS.end,
      rd1m: {}, plans: [first], cur: 0
    };
  }
  function openPlan(i) {
    var p = state.plans[i];
    state.cur = i;
    model = { start: state.start, end: state.end, rd1Key: state.start, rd1: rd1ListFor(state.start),
      id: p.id, name: p.name, star: p.star, fly: p.fly, base: p.base, auto: p.auto, marks: p.marks };
    undoStack = undoStacks[p.id] || (undoStacks[p.id] = []);
  }
  // RD1 ranges belong to one bid month, keyed by the month's start date.
  function rd1ListFor(startKey) {
    if (!state.rd1m[startKey]) state.rd1m[startKey] = [];
    return state.rd1m[startKey];
  }
  function syncOut() {
    state.start = model.start; state.end = model.end;
    state.rd1m[model.rd1Key] = model.rd1;
    state.plans[state.cur] = { id: model.id, name: model.name, star: !!model.star, fly: model.fly,
      base: model.base, auto: model.auto, marks: model.marks };
  }
  // Called when the bid month dates change: keep the old month's RD1 under its own
  // key and pick up the list saved for the new month.
  function changeMonth(startV, endV) {
    syncOut();
    model.start = startV; model.end = endV;
    if (startV && startV !== model.rd1Key) {
      model.rd1Key = startV;
      model.rd1 = rd1ListFor(startV);
    }
  }
  function saveModel() {
    syncOut();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }
  function newPlanId() { return 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e4); }
  function rd1Now() { return rd1KeysFor(buildGrid(model.start, model.end), model.rd1); }
  function rd1ForState() { return state.rd1m[state.start] || []; }

  var HATCH = '<svg class="pl-hx" viewBox="0 0 48 52" preserveAspectRatio="none" aria-hidden="true">';
  for (var hx = -52; hx <= 48; hx += 8) {
    HATCH += '<line x1="' + hx + '" y1="52" x2="' + (hx + 52) + '" y2="0"/>';
  }
  HATCH += '</svg>';

  function $(id) { return document.getElementById(id); }

  var impMessage = '';

  // Reads a schedule PDF for the planner only: pulls out which days were work,
  // off or HO, saves that under the planner's own key, then fills the carry-over.
  async function importPdf(file) {
    if (!file) return;
    impMessage = 'Reading ' + file.name + '...';
    render();
    try {
      if (!root.pdfjsLib || typeof root.extractFromPdf !== 'function' || typeof root.parseSchedule !== 'function') {
        impMessage = 'The PDF reader has not loaded yet. Connect to the internet once so it can load, then try again.';
        render();
        return;
      }
      var buf = await file.arrayBuffer();
      var pdf = await root.pdfjsLib.getDocument({ data: buf }).promise;
      var extracted = await root.extractFromPdf(pdf);
      if (!extracted.events || !extracted.events.length) {
        impMessage = 'No recognizable schedule rows were found in that PDF.';
        render();
        return;
      }
      var parsed = root.parseSchedule(extracted.bidPeriodLine, extracted.events);
      var from = parsed.bidPeriodStart ? key(parsed.bidPeriodStart) : null;
      var to = parsed.bidPeriodEnd ? key(parsed.bidPeriodEnd) : null;
      var fresh = saveImported(parsed.dayCodes, from, to);
      if (!fresh || !Object.keys(fresh).length) {
        impMessage = 'That PDF had no schedule days to use.';
        render();
        return;
      }
      var grid = buildGrid(model.start, model.end), imp = loadImported(), filled = 0;
      if (!grid.error && imp) {
        var targets = importFillTargets(grid, model.marks, imp.days);
        filled = targets.length;
        commit(function () {
          targets.forEach(function (c) { model.marks[key(c.date)] = imp.days[key(c.date)]; });
        });
      }
      var range = (parsed.bidPeriodStart && parsed.bidPeriodEnd)
        ? label(parsed.bidPeriodStart) + ' to ' + label(parsed.bidPeriodEnd) : file.name;
      impMessage = 'Imported ' + range + ': filled ' + filled + ' carry-over day' + (filled === 1 ? '' : 's') +
        '. Undo reverses it.';
      render();
    } catch (err) {
      impMessage = 'Could not read that PDF: ' + (err && err.message ? err.message : err);
      render();
    }
  }

  // Undo: remembers the marks before each change (in memory only).
  function commit(mutator) {
    var before = JSON.stringify(model.marks), beforeR = JSON.stringify(model.rd1);
    mutator();
    var changedM = JSON.stringify(model.marks) !== before, changedR = JSON.stringify(model.rd1) !== beforeR;
    if (changedM || changedR) {
      undoStack.push({ m: before, r: changedR ? beforeR : null });
      if (undoStack.length > 50) undoStack.shift();
    }
    saveModel();
    render();
  }

  function shortDay(d) { return label(d); }
  function windowText(w) {
    var when = shortDay(w.open) + ' to ' + shortDay(w.close);
    var st = w.status;
    if (st.state === 'open') return when + ' (open now)';
    if (st.state === 'closed') return when + ' (closed)';
    return when + ' (opens in ' + st.days + ' day' + (st.days === 1 ? '' : 's') + ')';
  }

  function renderExtras(grid) {
    $('plUndo').disabled = undoStack.length === 0;

    var imp = loadImported();
    var targets = (imp && !grid.error) ? importFillTargets(grid, model.marks, imp.days) : [];
    $('plFillImp').disabled = targets.length === 0;
    var impNote;
    if (impMessage) impNote = impMessage;
    else if (!imp) impNote = 'Choose last month\'s schedule PDF to fill the carry-over days. It stays on this device and is separate from the Importer.';
    else if (targets.length) impNote = targets.length + ' unmarked carry-over day' + (targets.length === 1 ? '' : 's') + ' can be filled from the schedule you imported here.';
    else impNote = 'Nothing to fill: the schedule you imported here has no data for the unmarked carry-over days.';
    $('plImpNote').textContent = impNote;

    renderPlans(grid);
    renderRd1(grid);

    var bw = grid.error ? null : bidWindows(model.start, model.end, new Date());
    $('plDeadlines').hidden = !bw;
    if (bw) {
      $('plDlTitle').textContent = 'Bid deadlines for ' + bw.name;
      $('plDlSdo').textContent = 'SDO/RDO bidding: ' + windowText(bw.sdo);
      $('plDlGrp').textContent = 'Bid groups bidding: ' + windowText(bw.group);
    }
  }

  var cmpChecked = {};

  function planSummary(i, grid) {
    syncOut();
    var p = state.plans[i];
    return summarize(grid, p.marks, p.fly, p.base, p.auto, rd1KeysFor(grid, rd1ForState()));
  }

  var inlineMode = null;      // null | 'rename' | 'delete' | 'restore'
  var lastDeleted = null;     // { plan, index, stack } so a deleted plan can be restored
  var pendingBackup = null;   // parsed backup waiting for confirmation
  var planFilter = '';

  function renderInline() {
    var box = $('plInline'), msg = $('plInlineMsg'), inp = $('plInlineInput');
    var show = true, ok = 'OK', no = 'Cancel', showInput = false;
    if (inlineMode === 'rename') { msg.textContent = 'Plan name'; showInput = true; ok = 'Save'; }
    else if (inlineMode === 'delete') { msg.textContent = 'Delete "' + model.name + '"?'; ok = 'Delete'; }
    else if (inlineMode === 'restore') {
      msg.textContent = 'Replace all plans on this device with the backup (' +
        pendingBackup.plans.length + ' plan' + (pendingBackup.plans.length === 1 ? '' : 's') + ')?';
      ok = 'Replace';
    } else if (lastDeleted) { msg.textContent = 'Deleted "' + lastDeleted.plan.name + '".'; ok = 'Restore'; no = 'Dismiss'; }
    else show = false;
    box.hidden = !show;
    inp.hidden = !showInput;
    if (showInput && document.activeElement !== inp) inp.value = model.name;
    $('plInlineOk').textContent = ok;
    $('plInlineNo').textContent = no;
  }

  function renderPlans(grid) {
    renderInline();
    var many = state.plans.length > 1;
    $('plBar').hidden = !many;
    $('plCmp').hidden = !many;
    $('plAddRow').hidden = many;
    if (!many) return;
    $('plStar').textContent = model.star ? 'Unstar' : 'Star';
    $('plFilterRow').hidden = state.plans.length < 7;
    var sel = $('plSel');
    sel.innerHTML = '';
    var q = planFilter.trim().toLowerCase();
    var order = state.plans.map(function (p, i) { return i; }).filter(function (i) {
      return i === state.cur || !q || state.plans[i].name.toLowerCase().indexOf(q) !== -1;
    }).sort(function (x, y) {
      return (state.plans[y].star ? 1 : 0) - (state.plans[x].star ? 1 : 0) || x - y;
    });
    order.forEach(function (i) {
      var p = state.plans[i];
      var o = document.createElement('option');
      o.value = i; o.textContent = (p.star ? '★ ' : '') + p.name;
      if (i === state.cur) o.selected = true;
      sel.appendChild(o);
    });
    $('plCount').textContent = (state.cur + 1) + ' of ' + state.plans.length;
    var list = $('plCmpList');
    list.innerHTML = '';
    state.plans.forEach(function (p) {
      var lab = document.createElement('label');
      lab.className = 'pl-cmp-item';
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = !!cmpChecked[p.id];
      cb.addEventListener('change', function () { cmpChecked[p.id] = cb.checked; renderCompare(); });
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(' ' + p.name));
      list.appendChild(lab);
    });
    renderCompare();
  }

  function renderCompare() {
    var box = $('plCmpTable');
    if (buildGrid(state.start, state.end).error) { box.innerHTML = ''; return; }
    var grid = buildGrid(state.start, state.end);
    var picked = [];
    state.plans.forEach(function (p, i) { if (cmpChecked[p.id]) picked.push(i); });
    if (picked.length < 2) {
      box.textContent = 'Tick two or more plans to compare them.';
      return;
    }
    var sums = picked.map(function (i) {
      var x = planSummary(i, grid);
      x._marks = state.plans[i].marks; x._rd1 = rd1KeysFor(grid, rd1ForState());
      return x;
    });
    function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
    var rows = [
      ['Days off (with RD1)', function (x) { return x.off + ' of ' + x.goal; }],
      ['RD1', function (x) { return x.rd1; }],
      ['HO days', function (x) { return x.ho; }],
      ['Work days', function (x) { return x.work; }],
      ['Longest work run', function (x) { return x.longestRun; }],
      ['Over 6 days', function (x) { var n = Object.keys(x.flaggedRun).length; return n ? n + ' days' : 'None'; }]
    ];
    var awd = awardedForMonth();
    if (awd) {
      rows.push(['Matches awarded', function (x) {
        var r = compareAwarded(grid, function (k) {
          if (x._rd1[k] === true) return 'o';
          if (x._rd1[k] === 'free') return 'h';
          return x._marks[k] || (x.implied[k] ? 'w' : null);
        }, awd.days);
        return r.matched + ' of ' + r.planned;
      }]);
    }
    var h = '<table class="pl-cmp"><tr><th></th>' + picked.map(function (i) {
      return '<th>' + esc(state.plans[i].name) + '</th>';
    }).join('') + '</tr>';
    rows.forEach(function (r) {
      h += '<tr><td>' + r[0] + '</td>' + sums.map(function (x) { return '<td>' + esc(r[1](x)) + '</td>'; }).join('') + '</tr>';
    });
    box.innerHTML = h + '</table>';
  }

  function renderRd1(grid) {
    var list = $('plRd1List');
    list.innerHTML = '';
    var total = 0;
    if (!grid.error) { var rk = rd1KeysFor(grid, model.rd1); total = Object.keys(rk).filter(function (k) { return rk[k] === true; }).length; }
    $('plRd1Count').textContent = model.rd1.length ? total + ' day' + (total === 1 ? '' : 's') + ', shared by every plan' : 'None added';
    model.rd1.forEach(function (r, i) {
      var row = document.createElement('div');
      row.className = 'pl-rd1-row';
      var a = parseDate(r.from), b = parseDate(r.to);
      var t = document.createElement('span');
      t.textContent = (isNaN(a) || isNaN(b)) ? 'Invalid range' : label(a) + ' to ' + label(b);
      var x = document.createElement('button');
      x.type = 'button'; x.className = 'pl-btn'; x.textContent = 'Remove';
      x.setAttribute('aria-label', 'Remove RD1 range ' + t.textContent);
      x.addEventListener('click', function () { commit(function () { model.rd1.splice(i, 1); }); });
      row.appendChild(t); row.appendChild(x);
      list.appendChild(row);
    });
  }

  // ---- Backup and restore -------------------------------------------------
  var AWARD_KEY = 'ua-planner-awarded-v1';
  function download(name, text, type) {
    var blob = new Blob([text], { type: type || 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function readJsonKey(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function exportBackup() {
    syncOut();
    var data = { app: 'ua-bid-planner', version: 2, savedAt: new Date().toISOString(),
      state: state, imported: readJsonKey(IMPORT_KEY), awarded: readJsonKey(AWARD_KEY) };
    var d = new Date();
    var name = 'bid-planner-backup-' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0') + '.json';
    download(name, JSON.stringify(data));
    $('plBackupNote').textContent = 'Saved ' + name + ' with ' + state.plans.length + ' plan' + (state.plans.length === 1 ? '' : 's') + '.';
  }
  function parseBackup(text) {
    var b;
    try { b = JSON.parse(text); } catch (e) { return null; }
    if (!b || b.app !== 'ua-bid-planner' || !b.state || !Array.isArray(b.state.plans) || !b.state.plans.length) return null;
    return { plans: b.state.plans, backup: b };
  }
  function applyBackup(pb) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(pb.backup.state));
      if (pb.backup.imported) localStorage.setItem(IMPORT_KEY, JSON.stringify(pb.backup.imported));
      if (pb.backup.awarded) localStorage.setItem(AWARD_KEY, JSON.stringify(pb.backup.awarded));
    } catch (e) { $('plBackupNote').textContent = 'Could not save the restored data on this device.'; return; }
    state = loadState();
    undoStacks = {}; cmpChecked = {}; lastDeleted = null; planFilter = '';
    openPlan(state.cur);
    saveModel();
    syncInputs();
    $('plStart').value = model.start; $('plEnd').value = model.end;
    $('plBackupNote').textContent = 'Restored ' + state.plans.length + ' plan' + (state.plans.length === 1 ? '' : 's') + '.';
  }

  // ---- Plan vs awarded (UI) -------------------------------------------------
  var awardMessage = '';
  function loadAwarded() {
    var a = readJsonKey(AWARD_KEY);
    return a && typeof a === 'object' && a.byStart && typeof a.byStart === 'object' ? a : { byStart: {} };
  }
  function awardedForMonth() { return loadAwarded().byStart[model.start] || null; }
  function planStatusFn(grid, s, rd1k) {
    return function (k) {
      if (rd1k[k] === true) return 'o';
      if (rd1k[k] === 'free') return 'h';
      return model.marks[k] || (s.implied[k] ? 'w' : null);
    };
  }
  async function loadAwardedPdf(file) {
    if (!file) return;
    awardMessage = 'Reading ' + file.name + '...';
    render();
    try {
      if (!root.pdfjsLib || typeof root.extractFromPdf !== 'function' || typeof root.parseSchedule !== 'function') {
        awardMessage = 'The PDF reader has not loaded yet. Connect to the internet once so it can load, then try again.';
        render(); return;
      }
      var pdf = await root.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      var extracted = await root.extractFromPdf(pdf);
      if (!extracted.events || !extracted.events.length) { awardMessage = 'No recognizable schedule rows were found in that PDF.'; render(); return; }
      var parsed = root.parseSchedule(extracted.bidPeriodLine, extracted.events);
      if (!parsed.bidPeriodStart || key(parsed.bidPeriodStart) !== key(parseDate(model.start))) {
        awardMessage = parsed.bidPeriodStart && parsed.bidPeriodEnd
          ? 'That schedule covers ' + label(parsed.bidPeriodStart) + ' to ' + label(parsed.bidPeriodEnd) + ', not the bid month in Setup.'
          : 'Could not read the bid period from that PDF.';
        render(); return;
      }
      var days = marksFromDayCodes(parsed.dayCodes);
      var a = loadAwarded();
      a.byStart[model.start] = { days: days, file: file.name };
      try { localStorage.setItem(AWARD_KEY, JSON.stringify(a)); } catch (e) { /* ignore */ }
      awardMessage = 'Loaded ' + file.name + '.';
      render();
    } catch (err) {
      awardMessage = 'Could not read that PDF: ' + (err && err.message ? err.message : err);
      render();
    }
  }
  function clearAwarded() {
    var a = loadAwarded();
    delete a.byStart[model.start];
    try { localStorage.setItem(AWARD_KEY, JSON.stringify(a)); } catch (e) { /* ignore */ }
    awardMessage = '';
    render();
  }
  function listDates(arr) { return arr.map(function (d) { return label(d); }).join(', '); }
  function renderAward(grid, s, rd1k) {
    var aw = awardedForMonth(), box = $('plAwardOut');
    $('plAwardClear').disabled = !aw;
    if (!aw) { box.textContent = awardMessage || 'Load the schedule you were awarded for this bid month to see how it differs from this plan.'; return null; }
    var r = compareAwarded(grid, planStatusFn(grid, s, rd1k), aw.days);
    var lines = [];
    lines.push('Awarded schedule: ' + aw.file + '.');
    lines.push('Matched this plan on ' + r.matched + ' of ' + r.planned + ' planned days.');
    if (r.offGotWork.length) lines.push('Wanted off, got work (' + r.offGotWork.length + '): ' + listDates(r.offGotWork) + '.');
    if (r.workGotOff.length) lines.push('Wanted work, got off (' + r.workGotOff.length + '): ' + listDates(r.workGotOff) + '.');
    if (r.hoDiff.length) lines.push('HO differences (' + r.hoDiff.length + '): ' + listDates(r.hoDiff) + '.');
    if (r.unplanned) lines.push(r.unplanned + ' day' + (r.unplanned === 1 ? '' : 's') + ' left unmarked in this plan were not compared.');
    if (awardMessage) lines.push(awardMessage);
    box.innerHTML = '';
    lines.forEach(function (t) { var d = document.createElement('div'); d.textContent = t; box.appendChild(d); });
    var diff = {};
    r.offGotWork.concat(r.workGotOff, r.hoDiff).forEach(function (d) { diff[key(d)] = true; });
    return diff;
  }

  function switchPlan(i) {
    if (i === state.cur || i < 0 || i >= state.plans.length) return;
    saveModel();
    openPlan(i);
    saveModel();
    syncInputs();
    render();
  }
  function addPlan(copy) {
    saveModel();
    var n = state.plans.length + 1, p;
    if (copy) {
      var src = state.plans[state.cur];
      p = cleanPlan(JSON.parse(JSON.stringify(src)), n - 1);
      p.name = (src.name + ' copy').slice(0, 40);
    } else {
      p = cleanPlan({}, n - 1);
      p.name = 'Plan ' + n;
    }
    p.id = newPlanId();
    state.plans.push(p);
    openPlan(state.plans.length - 1);
    saveModel();
    syncInputs();
    render();
  }
  function syncInputs() {
    $('plFly').value = model.fly;
    $('plBase').value = model.base;
    $('plAuto').checked = model.auto;
  }

  function render() {
    var grid = buildGrid(model.start, model.end);
    var gridEl = $('plGrid');
    gridEl.innerHTML = '';
    $('plErr').textContent = grid.error || '';
    if (grid.error) { $('plPeriod').textContent = ''; $('plSetupSum').textContent = 'Setup'; renderExtras(grid); return; }
    var rd1k = rd1KeysFor(grid, model.rd1);
    var s = summarize(grid, model.marks, model.fly, model.base, model.auto, rd1k);
    var diffK = renderAward(grid, s, rd1k) || {};

    grid.cells.forEach(function (c) {
      var k = key(c.date), isFree = rd1k[k] === 'free', isRd1 = rd1k[k] === true || isFree,
        mark = isFree ? 'h' : (isRd1 ? 'r' : model.marks[k]);
      var b = document.createElement('button');
      b.type = 'button';
      var cls = 'pl-c';
      if (!c.inMonth) cls += ' out';
      if (!c.editable) cls += ' inert';
      else if (mark) cls += ' ' + mark;
      else if (c.inMonth && s.implied[k]) cls += ' w auto';
      if (c.editable && s.flaggedRun[k]) cls += ' run';
      if (c.inMonth && diffK[k]) cls += ' diff';
      b.className = cls;
      var isStart = c.date.getTime() === grid.start.getTime();
      var mon = (c.date.getDate() === 1 || isStart) ? MN[c.date.getMonth()] : '';
      var mk = (c.editable && mark) ? (mark === 'r' ? 'RD1' : LABEL[mark]) : ((c.inMonth && s.implied[k]) ? 'Work' : '');
      var sub = (mon && mk) ? mon + ' ' + mk : (mon || mk);
      b.innerHTML = (c.inMonth ? '' : HATCH) +
        '<span class="pl-tx"><span>' + c.date.getDate() + '</span><small>' + sub + '</small></span>' +
        (isAnyHoliday(c.date) ? '<span class="pl-hol"></span>' : '');
      b.setAttribute('aria-label', label(c.date) + (c.inMonth ? '' : ' carry-over') +
        (!c.editable ? ' not editable' : (diffK[k] ? ' differs from the awarded schedule,' : '') + (isFree ? ' holiday inside your RD1 block, a free day off' : isRd1 ? ' RD1 day off, set in the RD1 section' : mark ? ARIA[mark] : ((c.inMonth && s.implied[k]) ? ' work, filled in automatically' : ' unmarked'))));
      if (c.editable && !isRd1) {
        b.addEventListener('click', function () {
          commit(function () {
            var n = nextMark(model.marks[k], c, !!(c.inMonth && s.implied[k]));
            if (n) model.marks[k] = n; else delete model.marks[k];
          });
        });
      }
      gridEl.appendChild(b);
    });

    $('plPeriod').textContent = 'Bid month: ' + label(grid.start) + ' to ' + label(grid.end) +
      ' (' + s.inMonthDays + ' days), plus 5 days before and after';
    $('plGoalLabel').textContent = 'Goal (' + s.base + ' + ' + s.fly + ' fly)';
    $('plGoal').textContent = s.goal;
    $('plOff').textContent = s.off;
    $('plRd1').textContent = s.rd1;
    $('plSetupSum').textContent = 'Setup: ' + label(grid.start) + ' to ' + label(grid.end) +
      ' \u00b7 RD1 ' + s.rd1 + ' \u00b7 ' + s.fly + ' fly + ' + s.base + ' days off';
    $('plNeed').textContent = s.needed;
    $('plHo').textContent = s.ho;
    $('plTot').textContent = s.totalWithHo;
    $('plWork').textContent = s.work;
    $('plRun').textContent = s.longestRun;
    $('plUn').textContent = s.unmarked;
    var hidden = Object.keys(rd1k).filter(function (k) {
      var m = model.marks[k];
      return m && m !== (rd1k[k] === 'free' ? 'h' : 'o');
    }).length;
    var notes = s.notes.slice();
    if (hidden) {
      notes.push(hidden + ' of your marks sit under RD1 days and are hidden. Remove the RD1 range to see them again.');
    }
    $('plNote').textContent = notes.join(' ');
    renderExtras(grid);
  }

  function periodCells() {
    var g = buildGrid(model.start, model.end);
    return g.error ? [] : g.cells.filter(function (c) { return c.inMonth; });
  }

  function init() {
    if (!$('plGrid')) return;
    var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    $('plHead').innerHTML = days.map(function (d) { return '<div class="pl-h">' + d + '</div>'; }).join('');
    $('plStart').value = model.start;
    $('plEnd').value = model.end;
    $('plFly').value = model.fly;
    $('plBase').value = model.base;
    $('plAuto').checked = model.auto;
    $('plAuto').addEventListener('change', function () { model.auto = $('plAuto').checked; saveModel(); render(); });
    function onDates() { changeMonth($('plStart').value, $('plEnd').value); impMessage = ''; saveModel(); render(); }
    $('plStart').addEventListener('change', onDates);
    $('plEnd').addEventListener('change', onDates);
    $('plBase').addEventListener('input', function () {
      model.base = clampBase($('plBase').value); saveModel(); render();
    });
    $('plBase').addEventListener('change', function () { $('plBase').value = model.base; });
    $('plFly').addEventListener('input', function () {
      model.fly = Math.max(0, Math.round(+$('plFly').value || 0)); saveModel(); render();
    });
    $('plFill').addEventListener('click', function () {
      commit(function () {
        var rk = rd1Now();
        periodCells().forEach(function (c) { var k = key(c.date); if (!model.marks[k] && !rk[k]) model.marks[k] = 'w'; });
      });
    });
    $('plClear').addEventListener('click', function () {
      commit(function () {
        periodCells().forEach(function (c) { delete model.marks[key(c.date)]; });
      });
    });
    $('plImpBtn').addEventListener('click', function () { $('plImpFile').click(); });
    $('plImpFile').addEventListener('change', function () {
      var f = $('plImpFile').files && $('plImpFile').files[0];
      $('plImpFile').value = '';
      importPdf(f);
    });
    $('plFillImp').addEventListener('click', function () {
      var grid = buildGrid(model.start, model.end), imp = loadImported();
      if (grid.error || !imp) return;
      impMessage = '';
      commit(function () {
        importFillTargets(grid, model.marks, imp.days).forEach(function (c) {
          model.marks[key(c.date)] = imp.days[key(c.date)];
        });
      });
    });
    try { if (localStorage.getItem('ua-planner-setup-open') === '0') $('plSetup').open = false; } catch (e) { /* ignore */ }
    $('plSetup').addEventListener('toggle', function () {
      try { localStorage.setItem('ua-planner-setup-open', $('plSetup').open ? '1' : '0'); } catch (e) { /* ignore */ }
    });
    $('plInfoBtn').addEventListener('click', function () {
      var open = $('plInfo').hidden;
      $('plInfo').hidden = !open;
      $('plInfoBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    $('plSel').addEventListener('change', function () { switchPlan(+$('plSel').value); });
    $('plAdd').addEventListener('click', function () { addPlan(false); });
    $('plAdd2').addEventListener('click', function () { addPlan(false); });
    $('plDup').addEventListener('click', function () { addPlan(true); });
    $('plDup2').addEventListener('click', function () { addPlan(true); });
    $('plRename').addEventListener('click', function () { inlineMode = 'rename'; renderInline(); $('plInlineInput').focus(); });
    $('plDel').addEventListener('click', function () { if (state.plans.length > 1) { inlineMode = 'delete'; renderInline(); } });
    $('plBackupSave').addEventListener('click', exportBackup);
    $('plBackupLoad').addEventListener('click', function () { $('plBackupFile').click(); });
    $('plBackupFile').addEventListener('change', function () {
      var f = $('plBackupFile').files && $('plBackupFile').files[0];
      $('plBackupFile').value = '';
      if (!f) return;
      f.text().then(function (t) {
        var pb = parseBackup(t);
        if (!pb) { $('plBackupNote').textContent = 'That file is not a bid planner backup.'; return; }
        pendingBackup = pb; inlineMode = 'restore'; $('plBackupNote').textContent = ''; renderInline();
      });
    });
    $('plAwardBtn').addEventListener('click', function () { $('plAwardFile').click(); });
    $('plAwardFile').addEventListener('change', function () {
      var f = $('plAwardFile').files && $('plAwardFile').files[0];
      $('plAwardFile').value = '';
      loadAwardedPdf(f);
    });
    $('plAwardClear').addEventListener('click', clearAwarded);
    $('plRemind').addEventListener('click', function () {
      var ics = reminderIcs(model.start, model.end, new Date());
      if (!ics) { $('plRemindNote').textContent = 'Enter a valid bid month in Setup first.'; return; }
      download('bid-deadlines-' + model.start + '.ics', ics, 'text/calendar');
      $('plRemindNote').textContent = 'Saved. Open the file to add 4 events with reminders to your calendar.';
    });
    $('plStar').addEventListener('click', function () { model.star = !model.star; saveModel(); render(); });
    $('plFilter').addEventListener('input', function () { planFilter = $('plFilter').value; renderPlans(); });
    $('plInlineNo').addEventListener('click', function () {
      if (inlineMode === null) lastDeleted = null;
      inlineMode = null; pendingBackup = null; render();
    });
    $('plInlineOk').addEventListener('click', function () {
      if (inlineMode === 'rename') {
        var n = $('plInlineInput').value.trim();
        if (n) { model.name = n.slice(0, 40); saveModel(); }
      } else if (inlineMode === 'delete' && state.plans.length > 1) {
        saveModel();
        var idx = state.cur, gone = state.plans.splice(idx, 1)[0];
        lastDeleted = { plan: gone, index: idx, stack: undoStacks[gone.id] || [] };
        delete undoStacks[gone.id]; delete cmpChecked[gone.id];
        openPlan(Math.min(idx, state.plans.length - 1));
        saveModel(); syncInputs();
      } else if (inlineMode === 'restore' && pendingBackup) {
        applyBackup(pendingBackup);
      } else if (inlineMode === null && lastDeleted) {
        state.plans.splice(lastDeleted.index, 0, lastDeleted.plan);
        undoStacks[lastDeleted.plan.id] = lastDeleted.stack;
        saveModel();
        openPlan(lastDeleted.index);
        lastDeleted = null;
        saveModel(); syncInputs();
      }
      inlineMode = null; pendingBackup = null;
      render();
    });
    $('plInlineInput').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') $('plInlineOk').click(); });
    $('plRd1Add').addEventListener('click', function () {
      var f = $('plRd1From').value, t = $('plRd1To').value;
      if (!f || !t) { $('plRd1Err').textContent = 'Enter both dates.'; return; }
      if (t < f) { $('plRd1Err').textContent = 'The end date is before the start date.'; return; }
      $('plRd1Err').textContent = '';
      var dup = model.rd1.some(function (r) { return r.from === f && r.to === t; });
      if (dup) { $('plRd1Err').textContent = 'That range is already added.'; return; }
      commit(function () { model.rd1.push({ from: f, to: t }); });
    });
    $('plUndo').addEventListener('click', function () {
      if (!undoStack.length) return;
      var e = undoStack.pop();
      model.marks = JSON.parse(e.m);
      if (e.r !== null) { model.rd1 = JSON.parse(e.r); state.rd1m[model.rd1Key] = model.rd1; }
      saveModel(); render();
    });
    render();
  }

  // Tabs: switch between the importer and the planner.
  function initTabs() {
    var tabs = document.querySelectorAll('[data-tab]');
    function show(name) {
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-tab') === name;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('[data-view]').forEach(function (v) {
        v.hidden = v.getAttribute('data-view') !== name;
      });
      try { localStorage.setItem('ua-last-tab', name); } catch (e) { /* ignore */ }
          if (name === 'planner' && $('plGrid') && $('plGrid').children.length) render();
    }
    tabs.forEach(function (t) { t.addEventListener('click', function () { show(t.getAttribute('data-tab')); }); });
    var last = 'planner';
    try { last = localStorage.getItem('ua-last-tab') || 'planner'; } catch (e) { /* ignore */ }
    show(last === 'importer' ? 'importer' : 'planner');
  }

  initTabs();
  init();
})(typeof window !== 'undefined' ? window : globalThis);
