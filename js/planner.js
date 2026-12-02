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
  function summarize(grid, marks, flyDays, baseDays, autoWork) {
    var fly = Math.max(0, Math.round(+flyDays || 0));
    var base = clampBase(baseDays === undefined ? BASE_DAYS_OFF : baseDays);
    var goal = base + fly;
    var off = 0, ho = 0, work = 0, unmarked = 0, inMonthDays = 0;
    grid.cells.forEach(function (c) {
      if (c.inMonth && marks[key(c.date)] === 'o') off++;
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
      fly: fly, base: base, goal: goal, off: off, ho: ho, work: work, unmarked: unmarked,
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

  var PlannerLogic = {
    BUF: BUF, parseDate: parseDate, key: key, label: label, addDays: addDays,
    isHoliday: isHoliday, buildGrid: buildGrid, nextMark: nextMark, summarize: summarize, clampBase: clampBase,
    marksFromDayCodes: marksFromDayCodes, importFillTargets: importFillTargets,
    bidWindows: bidWindows, saveImported: saveImported,
    LABEL: LABEL, ARIA: ARIA, MN: MN
  };
  root.PlannerLogic = PlannerLogic;
  if (typeof module !== 'undefined' && module.exports) module.exports = PlannerLogic;

  // ---------------------------------------------------------------- UI
  if (typeof document === 'undefined') return;

  var STORE_KEY = 'ua-bid-planner-v1';
  var DEFAULTS = { start: '2026-11-30', end: '2026-12-29', fly: 3, base: 13, auto: true, marks: {} };
  var model = loadModel();

  function loadModel() {
    try {
      var raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return {
          start: typeof raw.start === 'string' ? raw.start : DEFAULTS.start,
          end: typeof raw.end === 'string' ? raw.end : DEFAULTS.end,
          fly: isFinite(+raw.fly) ? Math.max(0, Math.round(+raw.fly)) : DEFAULTS.fly,
          base: clampBase(raw.base === undefined ? DEFAULTS.base : raw.base),
          auto: raw.auto === undefined ? DEFAULTS.auto : !!raw.auto,
          marks: raw.marks && typeof raw.marks === 'object' ? raw.marks : {}
        };
      }
    } catch (e) { /* storage unavailable or corrupt: start fresh */ }
    return { start: DEFAULTS.start, end: DEFAULTS.end, fly: DEFAULTS.fly, base: DEFAULTS.base, auto: DEFAULTS.auto, marks: {} };
  }
  function saveModel() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(model)); } catch (e) { /* ignore */ }
  }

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
  var undoStack = [];
  function commit(mutator) {
    var before = JSON.stringify(model.marks);
    mutator();
    if (JSON.stringify(model.marks) !== before) {
      undoStack.push(before);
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

    var bw = grid.error ? null : bidWindows(model.start, model.end, new Date());
    $('plDeadlines').hidden = !bw;
    if (bw) {
      $('plDlTitle').textContent = 'Bid deadlines for ' + bw.name;
      $('plDlSdo').textContent = 'SDO/RDO bidding: ' + windowText(bw.sdo);
      $('plDlGrp').textContent = 'Bid groups bidding: ' + windowText(bw.group);
    }
  }

  function render() {
    var grid = buildGrid(model.start, model.end);
    var gridEl = $('plGrid');
    gridEl.innerHTML = '';
    $('plErr').textContent = grid.error || '';
    if (grid.error) { $('plPeriod').textContent = ''; renderExtras(grid); return; }
    var s = summarize(grid, model.marks, model.fly, model.base, model.auto);

    grid.cells.forEach(function (c) {
      var k = key(c.date), mark = model.marks[k];
      var b = document.createElement('button');
      b.type = 'button';
      var cls = 'pl-c';
      if (!c.inMonth) cls += ' out';
      if (!c.editable) cls += ' inert';
      else if (mark) cls += ' ' + mark;
      else if (c.inMonth && s.implied[k]) cls += ' w auto';
      if (c.editable && s.flaggedRun[k]) cls += ' run';
      b.className = cls;
      var isStart = c.date.getTime() === grid.start.getTime();
      var mon = (c.date.getDate() === 1 || isStart) ? MN[c.date.getMonth()] : '';
      var mk = (c.editable && mark) ? LABEL[mark] : ((c.inMonth && s.implied[k]) ? 'Work' : '');
      var sub = (mon && mk) ? mon + ' ' + mk : (mon || mk);
      b.innerHTML = (c.inMonth ? '' : HATCH) +
        '<span class="pl-tx"><span>' + c.date.getDate() + '</span><small>' + sub + '</small></span>' +
        (isHoliday(c.date) ? '<span class="pl-hol"></span>' : '');
      b.setAttribute('aria-label', label(c.date) + (c.inMonth ? '' : ' carry-over') +
        (!c.editable ? ' not editable' : (mark ? ARIA[mark] : ((c.inMonth && s.implied[k]) ? ' work, filled in automatically' : ' unmarked'))));
      if (c.editable) {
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
    $('plNeed').textContent = s.needed;
    $('plHo').textContent = s.ho;
    $('plTot').textContent = s.totalWithHo;
    $('plWork').textContent = s.work;
    $('plRun').textContent = s.longestRun;
    $('plUn').textContent = s.unmarked;
    $('plNote').textContent = s.notes.join(' ');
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
    function onDates() { model.start = $('plStart').value; model.end = $('plEnd').value; impMessage = ''; saveModel(); render(); }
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
        periodCells().forEach(function (c) { if (!model.marks[key(c.date)]) model.marks[key(c.date)] = 'w'; });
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
    $('plUndo').addEventListener('click', function () {
      if (!undoStack.length) return;
      model.marks = JSON.parse(undoStack.pop());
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
    var last = 'importer';
    try { last = localStorage.getItem('ua-last-tab') || 'importer'; } catch (e) { /* ignore */ }
    show(last === 'planner' ? 'planner' : 'importer');
  }

  initTabs();
  init();
})(typeof window !== 'undefined' ? window : globalThis);
