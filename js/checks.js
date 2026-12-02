// Advisory schedule checks against the Pilot Agreement (UPA 23.3, Section 23,
// Instructor/Evaluator work rules). These only flag things worth a second look —
// they cannot know about proration, overtime/TIA flying, waivers or
// concurrence, so every message says what rule it came from.

const OFF_CODES = new Set(['RDO', 'RD1', 'HO', 'HOL', 'VDO', 'SD1', 'VACATION', 'LCN', 'FLIGHT']);
const RDO_CODES = new Set(['RDO', 'RD1']);
const HOLIDAY_CODES = new Set(['HO', 'HOL']);
const RESERVE_ONLY_CODES = new Set(['RSV', 'XS']);
const SIM_DAY_CODES = new Set(['FFS', 'FTDB', 'CQMV', 'CQT', 'CQTL', 'LDRQ', 'QPV', 'QMV', 'ROE']);

function ckDateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function ckFmt(d) {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function ckFmtTime(d) {
  return `${ckFmt(d)} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}
function ckAddDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

// Fourth Thursday of November.
function thanksgiving(year) {
  const first = new Date(year, 10, 1).getDay(); // 0=Sun
  const firstThursday = 1 + ((4 - first + 7) % 7);
  return new Date(year, 10, firstThursday + 21);
}

/**
 * Returns { info: string[], warnings: string[] } for a parseSchedule() result.
 */
function runScheduleChecks(result) {
  const info = [];
  const warnings = [];
  if (!result.bidPeriodStart || !result.bidPeriodEnd) {
    info.push('Bid period dates were not found in the PDF, so day-based checks were skipped.');
  }

  const days = [];
  if (result.bidPeriodStart && result.bidPeriodEnd) {
    for (let d = new Date(result.bidPeriodStart); d <= result.bidPeriodEnd; d = ckAddDays(d, 1)) {
      const codes = result.dayCodes[ckDateKey(d)] || [];
      const hasWork = codes.some((c) => !OFF_CODES.has(c));
      days.push({
        date: new Date(d),
        codes,
        isRdo: !hasWork && codes.some((c) => RDO_CODES.has(c)),
        isHoliday: !hasWork && codes.some((c) => HOLIDAY_CODES.has(c)),
        isWork: hasWork,
        isRealWork: codes.some((c) => !OFF_CODES.has(c) && !RESERVE_ONLY_CODES.has(c)),
      });
    }

    // --- Minimum days off (23-D-2-a) ---
    const rdoDays = days.filter((x) => x.isRdo).length;
    const holDays = days.filter((x) => x.isHoliday).length;
    info.push(`${rdoDays} RDO/RD1 days in this bid period${holDays ? ` (plus ${holDays} holiday day${holDays > 1 ? 's' : ''}, which are in addition to minimum days off per 23-D-5)` : ''}.`);
    if (rdoDays < 13) {
      warnings.push(`Only ${rdoDays} RDO/RD1 days; the minimum is 13 per bid period (UPA 23-D-2-a), though proration, overtime or TIA flying can lower it (23-D-2-b, never below 10 for a full month).`);
    }

    // --- Max six consecutive work days (23-D-3) ---
    const runs = (flagFn) => {
      const out = [];
      let start = null;
      let len = 0;
      for (const x of days) {
        if (flagFn(x)) {
          if (start === null) start = x.date;
          len += 1;
        } else {
          if (len > 6) out.push({ start, end: ckAddDays(x.date, -1), len });
          start = null; len = 0;
        }
      }
      if (len > 6) out.push({ start, end: days[days.length - 1].date, len });
      return out;
    };
    const withReserve = runs((x) => x.isWork);
    const withoutReserve = runs((x) => x.isRealWork);
    for (const r of withReserve) {
      const hardToo = withoutReserve.some((w) => w.start <= r.end && w.end >= r.start);
      warnings.push(
        `${r.len} consecutive work days ${ckFmt(r.start)}–${ckFmt(r.end)}; the limit is 6 without your concurrence or a bidding waiver (UPA 23-D-3). ` +
        (hardToo
          ? 'This holds even without counting reserve days.'
          : 'This counts reserve (RSV/XS) days as work days; the UPA text I read does not say whether they count.')
      );
    }

    // --- Holidays (23-D-5) ---
    const year = result.bidPeriodEnd.getFullYear();
    const holidays = [
      ['Thanksgiving', thanksgiving(year)],
      ['Thanksgiving', thanksgiving(year - 1)],
      ['Christmas Day', new Date(year, 11, 25)],
      ['Christmas Day', new Date(year - 1, 11, 25)],
      ['New Year\'s Day', new Date(year, 0, 1)],
    ];
    for (const [name, hd] of holidays) {
      const day = days.find((x) => ckDateKey(x.date) === ckDateKey(hd));
      if (day && day.isRealWork) {
        warnings.push(`Work is scheduled on ${name} (${ckFmt(hd)}); I/Es shall not be assigned to work on it (UPA 23-D-5).`);
      }
    }
  }

  // --- Event-level checks: overlap, 12 h rest, sim hours (23-E-2, 23-E-3) ---
  const timed = result.addedEvents
    .filter((e) => !e.isAllDay && e.startDate && e.endDate && !(e.category.code === 'XS'))
    .sort((a, b) => a.startDate - b.startDate);

  for (let i = 1; i < timed.length; i++) {
    const prev = timed[i - 1];
    const cur = timed[i];
    const gapMs = cur.startDate - prev.endDate;
    if (gapMs < 0) {
      warnings.push(`Overlap: ${prev.title} (${ckFmtTime(prev.startDate)}–${ckFmtTime(prev.endDate)}) and ${cur.title} (starts ${ckFmtTime(cur.startDate)}).`);
    } else if (gapMs < 12 * 3600 * 1000) {
      const h = (gapMs / 3600000).toFixed(1);
      warnings.push(`Only ${h} h between ${prev.title} (ends ${ckFmtTime(prev.endDate)}) and ${cur.title} (starts ${ckFmtTime(cur.startDate)}); at least 12 h free of duty is required between training assignments (UPA 23-E-2).`);
    }
  }

  const simHours = new Map();
  for (const e of timed) {
    if (!SIM_DAY_CODES.has(e.category.code)) continue;
    const k = ckDateKey(e.startDate);
    simHours.set(k, (simHours.get(k) || 0) + (e.endDate - e.startDate) / 3600000);
  }
  for (const [k, h] of simHours) {
    if (h > 6) {
      const [y, m, d] = k.split('-').map(Number);
      warnings.push(`${h.toFixed(1)} h of simulator events starting ${m}/${d}; the Denver limit is 6 h per day except certain Part 142 events (UPA 23-E-3).`);
    }
  }

  return { info, warnings };
}

if (typeof module !== 'undefined') {
  module.exports = { runScheduleChecks, thanksgiving };
}
