# Monthly spec re-check (runbook)

Goal: re-check every spec row against the platform's own page, update what changed, and flag anything the page no longer states, so Brian can confirm it. Never invent a value. The platform's own page always wins.

Tool: `python3 tools/spec-sheet/maintenance/specsheet.py` (run `--help`-style with no args for usage).

## Steps

1. **Snapshot first:** `python3 tools/spec-sheet/maintenance/specsheet.py snapshot /tmp/before`
2. **Social tab** (`data/social-and-ad-platforms.csv`): run `specsheet.py pages` to list rows grouped by Source URL. For each URL:
   - Open the page. Use Brian's work Chrome (Claude in Chrome, the browser labeled as his work computer). Read PDFs with WebFetch.
   - Compare every field of every row on that page (dimensions, ratio, file types, max size, duration, other limits).
   - Record each row in a batch JSON (format in `specsheet.py`):
     - `same`: page still says the same thing.
     - `changed`: page says something different. Put the new values in `set` (column names exactly as in the CSV). Keep the existing wording style: short, plain, units like `30MB`, `1080×1920`.
     - `needs_confirmation`: the page no longer states a value the row has, the page is gone or redirects somewhere unrelated, or a placement or format was removed. Keep the row's values and list what's missing in `missing`. Do **not** delete rows or values.
   - Skip rows whose page can't be opened by automation (Reddit). Don't touch them; list them in the report under "Couldn't check".
   - Apply batches with `specsheet.py apply BATCH.json` as you go.
3. **Streaming tab** (`data/streaming-video.csv`, rows are specs, columns are publishers): open each publisher source listed in the `Source URL` row. Edit cells that changed directly. If a value is no longer stated, keep it and add `(needs confirmation: not on page as of YYYY-MM-DD)` to the cell.
4. **IAB tab:** check the IAB source pages for a newer version of the guidelines; edit only if a new version is published.
5. **Horizon internal tab:** don't re-check (internal files). Leave as is.
6. Update `"updated"` in `data/meta.json` to today.
7. **Report:** `specsheet.py diff /tmp/before > /tmp/report.md`. Add short sections at the top:
   - Summary: pages checked, rows same / changed / needs confirmation, pages that couldn't be checked.
   - **Needs your confirmation** first (these are the action items).
8. **Test** the page loads with no console errors (Playwright, local `python3 -m http.server`), then commit as "Monthly spec re-check YYYY-MM" and push to `bkaufman7/ps-main-site` main (dev).
9. **Patch for prod:** `git format-patch <last commit Ben already has>..HEAD --stdout > spec-check-YYYY-MM.patch.txt`. If unsure what Ben has, make the patch from just this run's commit(s): `git format-patch -1 HEAD`. Ben applies with `git am --keep-cr`.
10. **Deliver** to Brian: the report (as a message and a file) and the patch file.
