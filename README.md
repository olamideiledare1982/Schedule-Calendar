# Schedule-Calendar

A PWA that parses a United instructor schedule PDF and generates a calendar (.ics) file to import.

Open the live page (once GitHub Pages is enabled for this repo) or `index.html` directly to use it. Install it to your phone's home screen for persistent, installable use (avoids the periodic storage-eviction issue plain browser tabs run into).

## What it does

1. Upload your monthly schedule PDF (exported from the United Instructor Schedule system).
2. It parses the PDF entirely on-device (no data leaves your browser) using the same row/column logic as the original native iOS app.
3. Review the parsed events, assumptions made, and any skipped/unparsed rows.
4. Download a `.ics` file and import it into your calendar app.

Re-importing an updated schedule won't create duplicate events — each event has a deterministic ID based on its type, date, and time, so calendar apps update matching events instead of duplicating them.

## Schedule rules

- **Left out:** RDO, RD1, SD1, VDO, HO/HOL (days off), LCN and Flight rows (flying markers).
- **RSV:** all-day "Reserve"; any printed window goes in the notes.
- **XS (canceled reserve):** timed event over the window in its description; all-day Reserve plus a notice if none is printed.
- **FFS, FTDB, CQMV, CQT, CQTL, QPV, QMV, LDRQ, ROE:** end 6:00 after the printed start.
- **Academic:** start plus up to 6 hours (a shorter printed window is honored). **ST, PPD, EDT, OT:** 8 hours. **PW:** all day.
- **TRADE rows:** not events; a note ("Trade: previously …") on that day's event.
- **Blank date cell:** the row belongs to the date above it.
- **Unknown codes:** left out and flagged, never guessed.
- **Classroom `DENA228(Max12)`:** location A228; Max12 is the room capacity (kept in notes).
- **File name:** `LASTNAME_monYYYY.ics`, month = the month the bid period ends in.
- **Re-import:** history is saved on download; changed events go up one SEQUENCE; dropped events are cancelled.
- **Schedule checks (advisory):** days off, 6 consecutive work days, 12 h rest, 6 h sim per day, holidays, overlaps, missing days (UPA 23.3, Section 23).
