# VTC Control Tower

MR and e-com fill rate panel: a static site on GitHub Pages, with Supabase for sign-in and data.

**No business data belongs in this repository.** It is public. Workbooks are uploaded through the panel and stored in Supabase, where only signed-in members can read them. `.gitignore` blocks Excel and CSV files.

## Monthly use

1. Sign in as an admin and open **Upload**.
2. Choose the monthly workbook. The panel reads the `PO` sheet and shows the totals before anything is saved.
3. Check the month and save. Uploading a month again replaces its figures; the upload record keeps every upload's totals.

## How figures are worked out

- SAMBC % and CFR % are `Qty Supplied ÷ PO Qty`, leaving out lines whose remark is `Open PO`.
- 95% and above is on target, 90 to 95% is watch, below 90% is red. Change these in `js/config.js`.
- A loss reason's figure is the units short for that reason ÷ all PO units, so the reasons add up to 100% minus SAMBC %.
- Each customer's channel and display name are in the `customers` table.

## Layout

| Path | What it is |
|---|---|
| `js/app.js` | Pages, sign-in, upload, TV mode |
| `js/figures.js` | The arithmetic |
| `js/workbook.js` | Reads the Excel file |
| `supabase/migrations/` | Tables, access rules and read functions |
| `supabase/functions/team/` | Creates and removes sign-ins |

There is no build step. To run it locally: `python3 -m http.server`.

## Publishing

GitHub Pages serves the `gh-pages` branch. After changing `main`, publish with `git push origin main:gh-pages`.
