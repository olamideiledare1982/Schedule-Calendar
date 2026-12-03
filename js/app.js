/* global pdfjsLib, extractFromPdf, parseSchedule, setInstructorEmployeeId, buildIcs, fullUid, runScheduleChecks */

const SETTINGS_KEY = 'ua-schedule-importer-settings-v1';
const HISTORY_KEY = 'ua-schedule-history-v1';

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* ignore */ }
  return { employeeId: 'U380460', calendarName: 'UA Schedule', stationSuffix: 'DEN' };
}
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
}

let settings = loadSettings();
let lastResult = null;

const el = {
  fileInput: document.getElementById('fileInput'),
  dropZone: document.getElementById('dropZone'),
  status: document.getElementById('status'),
  results: document.getElementById('results'),
  summary: document.getElementById('summary'),
  assumptions: document.getElementById('assumptions'),
  unparsed: document.getElementById('unparsed'),
  eventList: document.getElementById('eventList'),
  downloadBtn: document.getElementById('downloadBtn'),
  debugToggle: document.getElementById('debugToggle'),
  debugTable: document.getElementById('debugTable'),
  employeeId: document.getElementById('employeeId'),
  calendarName: document.getElementById('calendarName'),
  stationSuffix: document.getElementById('stationSuffix'),
  persistBadge: document.getElementById('persistBadge'),
};

el.employeeId.value = settings.employeeId;
el.calendarName.value = settings.calendarName;
el.stationSuffix.value = settings.stationSuffix;
setInstructorEmployeeId(settings.employeeId);

[el.employeeId, el.calendarName, el.stationSuffix].forEach((input) => {
  input.addEventListener('change', () => {
    settings = {
      employeeId: el.employeeId.value.trim().toUpperCase() || 'U380460',
      calendarName: el.calendarName.value.trim() || 'UA Schedule',
      stationSuffix: el.stationSuffix.value.trim().toUpperCase() || 'DEN',
    };
    saveSettings(settings);
    setInstructorEmployeeId(settings.employeeId);
  });
});

function setStatus(msg, isError = false) {
  el.status.textContent = msg;
  el.status.className = isError ? 'status error' : 'status';
}

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '{}'); } catch (e) { return {}; }
}
function saveHistory(h) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch (e) { /* ignore */ }
}

function localDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Groups history by bid period (falls back to the min/max event date span if
// the "Bid Period:" line wasn't found in the PDF) so a September re-import
// only gets diffed against the last September import, never against August.
function bidPeriodKey(result) {
  if (result.bidPeriodStart && result.bidPeriodEnd) {
    return `${localDateKey(result.bidPeriodStart)}_${localDateKey(result.bidPeriodEnd)}`;
  }
  if (result.addedEvents.length) {
    const times = result.addedEvents.map((e) => e.date.getTime());
    return `derived_${localDateKey(new Date(Math.min(...times)))}_${localDateKey(new Date(Math.max(...times)))}`;
  }
  return null;
}

/**
 * Compares this parse against the last schedule imported for the same bid
 * period. Anything that was in that last import but isn't in this one
 * (moved, dropped, replaced) is queued as a STATUS:CANCELLED entry for the
 * .ics — so re-importing an updated month both updates changed events (by
 * UID, matched automatically by the calendar app) AND removes ones that fell
 * off the schedule, with nothing to clean up by hand. Also updates the
 * stored history to this parse's events, ready for the next comparison.
 */
function eventHash(ev) {
  return JSON.stringify([
    ev.title, ev.isAllDay,
    ev.startDate ? ev.startDate.getTime() : null,
    ev.endDate ? ev.endDate.getTime() : null,
    ev.location || '', ev.notes || '',
  ]);
}

/**
 * Compares this parse against the last schedule DOWNLOADED for the same bid
 * period. Anything in that last download that isn't in this parse is queued
 * as a STATUS:CANCELLED entry. Each event also gets a SEQUENCE: unchanged
 * events keep theirs, changed events go up by one, and an event that comes
 * back after being cancelled goes above its cancellation — calendar apps
 * ignore an update whose SEQUENCE isn't higher.
 *
 * Nothing is saved here. History is only committed when the file is
 * downloaded (commit()), so reading the same PDF twice before downloading
 * can't erase the cancellations.
 */
function diffAgainstHistory(result, stationSuffix) {
  const key = bidPeriodKey(result);
  if (!key) {
    result.addedEvents.forEach((ev) => { ev.sequence = 0; });
    return { cancelled: [], commit: () => {}, changes: { firstImport: true, added: [], changed: [], removed: [] } };
  }
  const historyKey = `${stationSuffix}::${key}`;
  const cxKey = `${historyKey}::cancelled`;
  const history = loadHistory();
  const previousEntries = history[historyKey] || [];
  const cancelledSeq = history[cxKey] || {};
  const prevByUid = new Map(previousEntries.map((e) => [e.uid, e]));

  const currentUids = new Set();
  for (const ev of result.addedEvents) {
    const uid = fullUid(ev, stationSuffix);
    currentUids.add(uid);
    const hash = eventHash(ev);
    const prev = prevByUid.get(uid);
    let seq = 0;
    if (prev) seq = (prev.sequence || 0) + (prev.hash === hash ? 0 : 1);
    if (cancelledSeq[uid] !== undefined) seq = Math.max(seq, cancelledSeq[uid] + 1);
    ev.sequence = seq;
    ev._hash = hash;
    ev._uid = uid;
  }

  const removed = previousEntries.filter((entry) => !currentUids.has(entry.uid));
  const cancelledDescriptors = removed.map((entry) => ({
    uid: entry.uid,
    title: entry.title,
    isAllDay: entry.isAllDay,
    date: new Date(entry.date),
    startDate: entry.startDate != null ? new Date(entry.startDate) : null,
    endDate: entry.endDate != null ? new Date(entry.endDate) : null,
    sequence: (entry.sequence || 0) + 1,
  }));

  const changes = {
    firstImport: previousEntries.length === 0,
    added: result.addedEvents.filter((ev) => !prevByUid.has(ev._uid)),
    changed: result.addedEvents.filter((ev) => prevByUid.has(ev._uid) && prevByUid.get(ev._uid).hash !== ev._hash),
    removed: cancelledDescriptors,
  };

  const commit = () => {
    const h = loadHistory();
    const newCancelled = { ...(h[cxKey] || {}) };
    for (const c of cancelledDescriptors) newCancelled[c.uid] = c.sequence;
    for (const uid of currentUids) delete newCancelled[uid];
    h[historyKey] = result.addedEvents.map((ev) => ({
      uid: ev._uid,
      title: ev.title,
      isAllDay: ev.isAllDay,
      date: ev.date.getTime(),
      startDate: ev.startDate ? ev.startDate.getTime() : null,
      endDate: ev.endDate ? ev.endDate.getTime() : null,
      sequence: ev.sequence,
      hash: ev._hash,
    }));
    h[cxKey] = newCancelled;
    saveHistory(h);
  };

  return { cancelled: cancelledDescriptors, commit, changes };
}

async function handleFile(file) {
  if (!file) return;
  setStatus(`Reading ${file.name}...`);
  el.results.hidden = true;
  el.downloadBtn.disabled = true;

  try {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    setStatus('Extracting table rows...');
    const { bidPeriodLine, lastName, events: rawEvents } = await extractFromPdf(pdf);

    if (!rawEvents.length) {
      setStatus('No recognizable schedule rows were found in this PDF.', true);
      return;
    }

    setStatus('Parsing schedule rules...');
    const result = parseSchedule(bidPeriodLine, rawEvents);
    const diff = diffAgainstHistory(result, settings.stationSuffix);
    result.cancelledDescriptors = diff.cancelled;
    result.commitHistory = diff.commit;
    result.changes = diff.changes;
    result.lastName = lastName;
    result.checks = runScheduleChecks(result);
    lastResult = result;
    renderResult(result, rawEvents);
    const cancelNote = result.cancelledDescriptors.length
      ? ` — ${result.cancelledDescriptors.length} removed event(s) will be cancelled on import.`
      : '';
    setStatus(`Done — ${result.addedEvents.length} event(s) ready.${cancelNote}`);
    el.downloadBtn.disabled = result.addedEvents.length === 0;
  } catch (err) {
    console.error(err);
    setStatus(`Couldn't read that PDF: ${err.message || err}`, true);
  }
}

function renderResult(result, rawEvents) {
  el.results.hidden = false;

  const bidRange = result.bidPeriodStart && result.bidPeriodEnd
    ? `${result.bidPeriodStart.toLocaleDateString()} – ${result.bidPeriodEnd.toLocaleDateString()}`
    : 'not found in PDF';
  const cancelSummary = result.cancelledDescriptors && result.cancelledDescriptors.length
    ? `  •  ${result.cancelledDescriptors.length} removed event(s) to cancel`
    : '';
  el.summary.textContent = `Bid period: ${bidRange}  •  ${result.addedEvents.length} event(s) to import  •  ${result.unparsedLines.length} row(s) skipped/unparsed${cancelSummary}`;

  renderExtras(result);

  el.eventList.innerHTML = '';
  for (const ev of result.addedEvents) {
    const li = document.createElement('li');
    const when = ev.isAllDay
      ? ev.date.toLocaleDateString()
      : `${ev.startDate.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} – ${ev.endDate.toLocaleTimeString([], { timeStyle: 'short' })}`;
    li.innerHTML = `<strong>${escapeHtml(ev.title)}</strong><br><span class="meta">${when}${ev.location ? ' · ' + escapeHtml(ev.location) : ''}</span>`;
    el.eventList.appendChild(li);
  }

  el.assumptions.innerHTML = '';
  for (const a of result.assumptions) {
    const li = document.createElement('li');
    li.textContent = a.message;
    el.assumptions.appendChild(li);
  }
  document.getElementById('assumptionsSection').hidden = result.assumptions.length === 0;

  el.unparsed.innerHTML = '';
  for (const line of result.unparsedLines) {
    const li = document.createElement('li');
    li.textContent = line;
    el.unparsed.appendChild(li);
  }
  document.getElementById('unparsedSection').hidden = result.unparsedLines.length === 0;

  el.debugTable.innerHTML = '';
  const header = document.createElement('tr');
  ['Date', 'SIM/Loc', 'Type', 'Start', 'Tail (students/description)'].forEach((h) => {
    const th = document.createElement('th');
    th.textContent = h;
    header.appendChild(th);
  });
  el.debugTable.appendChild(header);
  for (const raw of rawEvents) {
    const tr = document.createElement('tr');
    [raw.date, raw.simLoc, raw.type, raw.start, raw.tailText].forEach((v) => {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    });
    el.debugTable.appendChild(tr);
  }
}

function fillList(sectionId, listId, lines) {
  const ul = document.getElementById(listId);
  ul.innerHTML = '';
  for (const line of lines) {
    const li = document.createElement('li');
    li.textContent = line;
    ul.appendChild(li);
  }
  document.getElementById(sectionId).hidden = lines.length === 0;
}

function shortDate(d) { return `${d.getMonth() + 1}/${d.getDate()}`; }
function shortTime(d) { return `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`; }
function describeEvent(ev) {
  const when = ev.isAllDay ? 'all day' : `${shortTime(ev.startDate)}–${shortTime(ev.endDate)}`;
  return `${shortDate(ev.date)} ${ev.title} (${when})`;
}

function renderExtras(result) {
  // Needs attention: unknown codes, missing days, unparsed rows
  const attention = [];
  for (const u of result.unknownRows) {
    attention.push(`${shortDate(u.date)}: unrecognized code "${u.code}" — left OUT of the calendar. Row: ${u.text}. Tell me what it is.`);
  }
  if (result.coverage.missing.length) {
    attention.push(`No schedule row found for ${result.coverage.missing.length} day(s) in the bid period: ${result.coverage.missing.map(shortDate).join(', ')}. The PDF may be cut off — check that it prints every page.`);
  }
  for (const line of result.unparsedLines) attention.push(line);
  fillList('attentionSection', 'attention', attention);

  // Changes since the last download
  const ch = result.changes;
  const changeLines = [];
  if (ch) {
    if (ch.firstImport) {
      changeLines.push('No earlier download for this bid period on this device, so every event is new.');
    } else if (!ch.added.length && !ch.changed.length && !ch.removed.length) {
      changeLines.push('Nothing changed since the last download.');
    } else {
      for (const ev of ch.added) changeLines.push(`Added: ${describeEvent(ev)}`);
      for (const ev of ch.changed) changeLines.push(`Changed: ${describeEvent(ev)}`);
      for (const d of ch.removed) {
        const when = d.isAllDay ? 'all day' : `${shortTime(d.startDate)}–${shortTime(d.endDate)}`;
        changeLines.push(`Removed: ${shortDate(d.date)} ${d.title} (${when})`);
      }
    }
  }
  fillList('changesSection', 'changes', changeLines);

  // Schedule checks
  const checks = result.checks || { info: [], warnings: [] };
  const checkLines = [...checks.warnings.map((w) => `⚠ ${w}`), ...checks.info];
  if (checkLines.length) checkLines.push('These checks are advisory: they cannot see proration, overtime, waivers or concurrence, and they come from the UPA 23.3 text.');
  fillList('checksSection', 'checks', checkLines);

  // Left out of the calendar
  const byCode = new Map();
  for (const sk of result.skippedRows) {
    if (!byCode.has(sk.code)) byCode.set(sk.code, []);
    byCode.get(sk.code).push(sk.date);
  }
  const skippedLines = [];
  for (const [code, dates] of byCode) {
    const listDates = (code === 'RDO' || code === 'RD1') ? '' : `: ${dates.map(shortDate).join(', ')}`;
    skippedLines.push(`${code} × ${dates.length}${listDates}`);
  }
  fillList('skippedSection', 'skipped', skippedLines);
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

el.debugToggle.addEventListener('click', () => {
  const table = document.getElementById('debugSection');
  table.hidden = !table.hidden;
  el.debugToggle.textContent = table.hidden ? 'Show raw extracted rows' : 'Hide raw extracted rows';
});

el.downloadBtn.addEventListener('click', () => {
  if (!lastResult || !lastResult.addedEvents.length) return;
  const ics = buildIcs(lastResult.addedEvents, {
    calendarName: settings.calendarName,
    stationSuffix: settings.stationSuffix,
    cancelledDescriptors: lastResult.cancelledDescriptors || [],
  });
  if (lastResult.commitHistory) lastResult.commitHistory();
  const blob = new Blob([ics], { type: 'text/calendar' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const stamp = new Date().toISOString().slice(0, 10);
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const end = lastResult.bidPeriodEnd;
  if (lastResult.lastName && end) {
    // Bid month = the month the bid period ends in (e.g. 11/30–12/29 is December).
    const safeName = lastResult.lastName.replace(/[^A-Za-z0-9-]/g, '');
    a.download = `${safeName}_${months[end.getMonth()]}${end.getFullYear()}.ics`;
  } else {
    a.download = `ua-schedule-${stamp}.ics`;
  }
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

el.fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));

['dragenter', 'dragover'].forEach((evt) =>
  el.dropZone.addEventListener(evt, (e) => { e.preventDefault(); el.dropZone.classList.add('drag'); })
);
['dragleave', 'drop'].forEach((evt) =>
  el.dropZone.addEventListener(evt, (e) => { e.preventDefault(); el.dropZone.classList.remove('drag'); })
);
el.dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
});
el.dropZone.addEventListener('click', () => el.fileInput.click());

// Ask iOS/Android to exempt this app's storage from periodic eviction. This,
// combined with manifest display:standalone and being launched from the
// home-screen icon (not a Safari tab), is what actually prevents the 7-day
// wipe the old attempt hit.
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().then((granted) => {
    el.persistBadge.textContent = granted ? 'Persistent storage: on' : 'Persistent storage: not granted (install to home screen to enable)';
    el.persistBadge.className = granted ? 'badge ok' : 'badge warn';
  });
} else {
  el.persistBadge.textContent = 'Persistent storage: unsupported in this browser';
  el.persistBadge.className = 'badge warn';
}

// A new version installs in the background and takes over by itself; this banner
// tells the person it is ready so they can reload into it. It does not appear on
// the very first visit (no earlier version was running).
function showUpdateBanner() {
  if (document.getElementById('updBanner')) return;
  const bar = document.createElement('div');
  bar.id = 'updBanner';
  bar.className = 'upd-banner';
  bar.setAttribute('role', 'status');
  const msg = document.createElement('span');
  msg.textContent = 'New version available.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Reload';
  btn.addEventListener('click', () => location.reload());
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'upd-x';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '\u00d7';
  close.addEventListener('click', () => bar.remove());
  bar.append(msg, btn, close);
  document.body.appendChild(bar);
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) showUpdateBanner();
  });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const check = () => { reg.update().catch(() => {}); };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
    check();
  }).catch((e) => console.warn('SW registration failed', e));
}
