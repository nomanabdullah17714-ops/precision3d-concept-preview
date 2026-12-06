# Concept page audit

`audit.js` opens `index.html` in headless Chromium at a 390px mobile viewport and a 1366px desktop viewport and runs about a hundred checks:

- **Self-contained:** no external URLs in the file, and every request that leaves the local server is blocked and fails the run.
- **Rendering:** all sections render with headings, in-page links resolve, images decode, graphics slots fill, no horizontal overflow, no JavaScript errors.
- **EN/FI:** the toggle switches copy and `html lang`, no raw i18n keys show, Finnish copy is actually translated, the choice survives a reload.
- **Consent:** the banner shows on first visit, nothing but essential settings is stored before a choice, "Essential only" keeps briefs out of storage, settings and "Accept all" turn functional storage on.
- **Quote brief:** validation errors, the completeness meter, the compiled brief, the download, "New brief", and the email draft (`mailto:` recipients, subject with the brief reference, body contents) in both languages.
- **Widgets:** project finder, material tabs and filters, FAQ, concept notes, assistant and WhatsApp previews, sample STL viewer, theme toggle (desktop) and menu (mobile).

Screenshots (viewport, full page, compiled brief, Finnish) and `report.md`/`report.json` land in `audit-output/`. In CI they are uploaded as the `audit-output` artifact and the report is shown on the run's summary page.

## Run it locally

```sh
npm ci
npx playwright install chromium
npm run audit
```

## Pinning the email draft

The email draft must go to the two Precision3D contact addresses. Set these repository variables (Settings > Secrets and variables > Actions > Variables) and the workflow will check them on every run:

| Variable | Checks |
|---|---|
| `PREVIEW_MAILTO` | overrides who the brief's `mailto:` must go to (comma-separated). Default: the two Precision3D contact addresses |
| `PREVIEW_SUBJECT_PREFIX` | the email subject starts with this text, e.g. `[Concept preview]` |

Locally, pass them as `EXPECTED_MAILTO` and `EXPECTED_SUBJECT_PREFIX`.
