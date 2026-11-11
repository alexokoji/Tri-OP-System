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
assets/js/shell/           router and page frame (top bar), global events, start-up
pages/home/home.js         the Home menu: one card per area the person may open (there is no sidebar)
pages/<module>/data.js     the module's loaders (API rows to screen records), what each route needs, API actions
pages/<module>/index.js    the module's page header, tabs and shared helpers
pages/<module>/<tab>.js    one file per tab (e.g. pages/crm/leads.js, pages/finance/invoices.js)
```

Modules: `dashboard`, `mywork`, `approvals`, `inventory`, `crm`, `realtors`, `cx`, `finance`, `accounting`, `hr`, `performance`, `learning`, `work` (tasks and projects), `reports`, `chat`, `admin`, plus `auth` (sign-in), `public` (Form A, lead form, document verification), `search`, `notifications` and `profile`.

The scripts are plain (non-module) scripts that share one global scope, so **the order in `index.html` matters**: a file may use anything defined by the files listed before it.

## Light and dark theme

Every colour in the stylesheets is a token (`--surface`, `--ink`, `--muted`, `--line`, `--card`, `--bar`, ...). The light values are in `assets/css/app.css`; the dark values are in `assets/css/theme.css` under `html[data-theme="dark"]`. The toggle (moon/sun) is in the page header; the choice is kept in `localStorage` as `triop.theme` and applied before the styles load, so there is no flash. Brand colours (`--forest`, `--lawn`, `--tea`) keep their value in both themes. Printed documents and previews (`.doc`) always stay light. When adding styles, use the tokens: never write a literal white or dark text colour for something that sits on a themed surface.

## One look on every screen

The whole interface is white cards with a soft shadow on a light page, with one dark green (`--forest`, #003D20) for icons, buttons, highlight cards, tabs and chart fills. There is no second green: no lime, no pale mint (the old `--lawn` and `--tea` tokens now resolve to the dark green and a neutral grey). Dark mode uses the same dark green for buttons, tabs and highlight cards (with a thin light edge so they read against the charcoal page); icons, links and chart fills use a light neutral there. The page colour (`--page-a`, `--page-b`), the card shadow (`--card-shadow`) and the icon colours (`--icon-bg`, `--icon-fg`) are tokens in `assets/css/app.css` (light) and `assets/css/theme.css` (dark); the last block of `theme.css` applies them to every page. Do not give a card a pale-green background: cards use `--card` (white) and the items inside them use `--surface`.

## Home menu instead of a sidebar

There is no side rail. After sign-in the person lands on **Home** (`#/home`), a headline ("What would you like to do today?") and a grid of white cards, one for every area their role may open, each with a coloured icon and a one-line description. Pressing a card opens that area. On every page the **Menu** button at the left of the top bar returns to Home. The card list comes from the `NAV` array in `assets/js/shell/router.js` (filtered with `allowed()`); the descriptions and icon colours are in `pages/home/home.js`. To add an area, add it to `NAV`, `PAGES`, and `HOME_INFO`. On a phone the top bar is two rows (buttons, then search) and the cards sit two across.

## Page titles

Every page has a centred title with no icon: the area name (Sales, Money, ...) in small grey type above it, the title in bold, and a summary line. `pageHead()` in `assets/js/ui/page.js` builds it and writes "and" as "&" (titles, tab labels and the Home cards use "&"). When the page has tabs, `placeHeader()` in `assets/js/shell/router.js` moves the page's action buttons (New lead, New user, ...) onto the tab line, at the right end, and keeps the tabs centred when they fit on one line. Do not put an icon in a title: `pi()` is kept only so older title strings still work.

## Admin console menu and the Back button

The Admin console (`#/admin`) is a menu of cards of its own (Users, Roles & Permissions, Departments & Companies, Approval Rules, Settings & Numbering, Document Templates, Lookup Lists, Integrations, Data Administration, Chat Administration, Audit Log), built by `admMenu()` in `pages/admin/index.js`; only the cards the person may open are shown. Each card opens its page (`#/admin/<card>`) with its own title and no tab bar. Every page except Home has a **Back** button in the top bar (`ACT['back']` in `pages/notifications/notifications.js`) that returns to the previous page, and the **Menu** button still goes straight to Home. Page titles, menu names and tab labels are Title Case (`tc()` in `assets/js/ui/page.js`); the profile page is titled "My Profile".

## Loading screen and motion

Opening a page from a menu (Home, or the Admin console menu) shows the pulsing-logo loading screen (`preShow()` / `preHide()` in `assets/js/ui/preloader.js`, driven by `render()` in `assets/js/shell/router.js`). It stays up until the page's data has arrived and the page is drawn (and its fonts and pictures are ready), for at least half a second so it never flashes, and is dropped after 15 seconds at most. Tab changes, the Back button and the Menu button do not show it. Pages, cards, table rows and lists ease in, buttons lift on hover and press in on tap, dialogs and drawers animate, and the light and dark themes cross-fade; all of it is in the last block of `assets/css/theme.css` and is switched off by the device's reduced-motion setting.

## Sticky header

The top bar (Back, Menu, search, Quick create, theme, bell, profile) is sticky: it stays at the top while the page scrolls, on a frosted background, with a soft edge once the page has moved. On a phone the search row tucks away when scrolling down and comes back when scrolling up. The rules are at the end of `assets/css/theme.css`, and the scroll handler is at the end of `assets/js/shell/router.js`.

## Logo

Two files in `assets/img/`: `logo-full.png` (the mark with the "Triconna Real Estate" wording in white, for the loading screen on dark green) and `logo-mark.png` (the green square with the leaf, used everywhere else: the Menu button, the sign-in page, letters and public pages). `logoSvg()` in `assets/js/ui/primitives.js` returns the mark as an image. The browser tab icon is `assets/icons/favicon-32.png` / `favicon-64.png`, and the home-screen icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`) are the mark on the dark green. To change the logo, replace these files and keep the names.
