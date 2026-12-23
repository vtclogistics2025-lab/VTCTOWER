# VTC Control Tower

MR and e-com fill rate panel: a static site on GitHub Pages, with Supabase for sign-in and data.

**No business data belongs in this repository.** It is public. Workbooks are uploaded through the panel and stored in Supabase, where only signed-in members can read them. `.gitignore` blocks Excel and CSV files.

## Monthly use

1. Sign in as an admin and open **Upload**.
2. Choose one or more monthly workbooks. The panel reads each `PO` sheet and takes the month from the file name, or from the appointment dates.
3. Check the totals and row notes, then save. Uploading a month again replaces it, so the running month can be uploaded as often as needed.

A bad row never stops a file. Totals and rows without a customer or quantity are left out; other gaps are filled or counted. Copied rows are counted, because the workbook's own pivots count them. Every such row is listed with the upload.

## How figures are worked out

- SAMBC % and CFR % are `Qty Supplied ÷ PO Qty`, leaving out lines whose remark is `Open PO`.
- 95% and above is on target, 90 to 95% is watch, below 90% is red. Change these in `js/config.js`.
- A loss reason's figure is the units short for that reason ÷ all PO units, so the reasons add up to 100% minus SAMBC %.
- Each customer's channel and display name are in the `customers` table.

The loss reason comes from `Remarks`; one-off texts there fall back to `Final Remarks`.

## Layout

| Path | What it is |
|---|---|
| `js/app.js` | Pages, sign-in, upload |
| `js/tv.js` | TV mode. `/tv` opens it directly |
| `js/figures.js` | The arithmetic |
| `js/workbook.js` | Reads the Excel files (`js/reader.js` runs it in the background) |
| `supabase/migrations/` | Tables, access rules and read functions |
| `supabase/functions/team/` | Creates and removes sign-ins |

To run it locally: `python3 -m http.server`. No build is needed for that. Publishing runs `build/build.js`, which converts the scripts and styles for the old browsers built into TVs (from Chrome 47).

## Publishing

GitHub Pages serves the `gh-pages` branch. Commit to `main`, then run `./publish.sh`. It puts the files in a folder named after the commit, so browsers load the new version by themselves, and keeps the previous folder for pages that are still open.
