# Tri-OP web interface

The approved prototype (`tri-op-1.html`), split into one file per page. The design is unchanged; what changed is where the data comes from: every screen now reads from and saves to the Tri-OP backend API. Sign in with the work email and password (two-factor for the roles that require it). On a server started in demo mode the sign-in page also lists the demo accounts. How the screens are connected is explained in [CONNECTING.md](CONNECTING.md); what is not connected yet is listed in [STATUS.md](STATUS.md).

## Run it

- With the backend: `npm run dev` in the repository root, then open <http://localhost:3000/app/>.
- The interface is plain static files with no build step. Any web server can serve `frontend/`; it talks to the API on the same address, or on the address set in `window.TRIOP_API_BASE` before the scripts load (the backend allows cross-origin calls from the origins in `CORS_ORIGIN`).

## Layout

```
index.html                 page skeleton; loads the stylesheet and the scripts below, in order
assets/css/app.css         base styles and the colour tokens (Triconna brand, light values)
assets/css/theme.css       the dark theme's token values, and light "paper" for documents
assets/js/vendor/          QR code generator
assets/js/api/             API client, sign-in and session, directory, shell counters
assets/js/core/            utilities, data store, session, roles and permissions, notifications
assets/js/ui/              theme toggle (theme.js), loading screen (preloader.js), icons and pills, page furniture and charts, modals and drawers, forms, tables, calendar
assets/js/engine/          business rules: ledger, plots, sales and payments, Tri-Pay, approvals, documents, KPIs, scheduled jobs
assets/js/shell/           router and navigation, global events, start-up
pages/<module>/data.js     the module's loaders (API rows to screen records), what each route needs, API actions
pages/<module>/index.js    the module's page header, tabs and shared helpers
pages/<module>/<tab>.js    one file per tab (e.g. pages/crm/leads.js, pages/finance/invoices.js)
```

Modules: `dashboard`, `mywork`, `approvals`, `inventory`, `crm`, `realtors`, `cx`, `finance`, `accounting`, `hr`, `performance`, `learning`, `work` (tasks and projects), `reports`, `chat`, `admin`, plus `auth` (sign-in), `public` (Form A, lead form, document verification), `search`, `notifications` and `profile`.

The scripts are plain (non-module) scripts that share one global scope, so **the order in `index.html` matters**: a file may use anything defined by the files listed before it.

## Light and dark theme

Every colour in the stylesheets is a token (`--surface`, `--ink`, `--muted`, `--line`, `--card`, `--bar`, ...). The light values are in `assets/css/app.css`; the dark values are in `assets/css/theme.css` under `html[data-theme="dark"]`. The toggle (moon/sun) is in the page header; the choice is kept in `localStorage` as `triop.theme` and applied before the styles load, so there is no flash. Brand colours (`--forest`, `--lawn`, `--tea`) keep their value in both themes. Printed documents and previews (`.doc`) always stay light. When adding styles, use the tokens: never write a literal white or dark text colour for something that sits on a themed surface.
