# Tri-OP web interface

The approved prototype (`tri-op-1.html`), split into one file per page. The design and behaviour are unchanged: the code is the prototype's own, only moved into separate files. It still runs on the prototype's demo data, kept in the browser (`localStorage`); it does not call the backend API yet.

## Run it

- With the backend: `npm run dev` in the repository root, then open <http://localhost:3000/app/>.
- On its own: open `frontend/index.html` in a browser. No build step is needed.

## Layout

```
index.html                 page skeleton; loads the stylesheet and the scripts below, in order
assets/css/app.css         all styles (Triconna brand)
assets/js/vendor/          QR code generator
assets/js/core/            utilities, data store, session, roles and permissions, notifications
assets/js/ui/              icons and pills, page furniture and charts, modals and drawers, forms, tables, calendar
assets/js/engine/          business rules: ledger, plots, sales and payments, Tri-Pay, approvals, documents, KPIs, scheduled jobs
assets/js/data/            demo data
assets/js/shell/           router and navigation, global events, start-up
pages/<module>/index.js    the module's page header, tabs and shared helpers
pages/<module>/<tab>.js    one file per tab (e.g. pages/crm/leads.js, pages/finance/invoices.js)
```

Modules: `dashboard`, `mywork`, `approvals`, `inventory`, `crm`, `realtors`, `cx`, `finance`, `accounting`, `hr`, `performance`, `learning`, `work` (tasks and projects), `reports`, `chat`, `admin`, plus `auth` (sign-in), `public` (Form A, lead form, document verification), `search`, `notifications` and `profile`.

The scripts are plain (non-module) scripts that share one global scope, so **the order in `index.html` matters**: a file may use anything defined by the files listed before it.
