# Connecting the screens to the API

The screens are the approved prototype, unchanged in design. They used to read and write an in-browser demo database. They now read from and write to the Tri-OP backend API. This note explains how, so every module is done the same way.

## How it fits together

- `assets/js/api/client.js`: `API.get/post/put/patch/del(path, body)`, `API.list(path, query)` (returns the `data` array, or `[]` when the role may not see it), `API.all(path, query)` (every page of a paged list), `API.maybe(path)` (null when forbidden or missing), `API.upload(file)`.
  Helpers: `naira(kobo)` and `kobo(naira)` (**money in the API is integer kobo; screens show naira**), `ms(timestamp)` (epoch ms, which the screens use for `ts`, `created` and similar), `day(timestamp)` (`YYYY-MM-DD`, which the screens use for dates), `capWords(snake_case)`.
  `apiAct(fn, { reload: [collections], ok: 'toast text' })` runs an API call from a button or form: on failure it shows the server's message as a toast, and on success it invalidates the named collections, reloads them and redraws.
  `notYet('Feature')` (a toast) and `notYetNote('Feature')` (an info banner) are for prototype features the backend does not support yet.
- `assets/js/core/store.js`: `DB` is now an **in-memory cache**. `DB.q(c)` and `DB.get(c, id)` work as before. Each collection has a loader `COLL[name] = async () => rows`, which fetches from the API and **maps rows into the field names the prototype screens already use**. `DB.ensure([names])` loads missing collections and `DB.invalidate([names])` marks them stale. `DB.add` and `DB.set` only change the cache: never use them to "save" business data. Use them only for screen-only state, or to patch a cached record after an API call succeeded.
- `NEEDS[module] = (parts, q) => [collection names]`: the router loads these before drawing the module's page, and shows a loading state meanwhile. `refresh()` reloads anything invalidated and redraws.
- `assets/js/core/session.js` and `assets/js/api/session.js`: `me()` is the signed-in person (`id, name, email, role, roles, roleLabel, dept, deptId, title, manager, co`). `SESS.perms` holds the backend grants (`module -> action -> scope`). `perm(module, action)` and `permScope(module, action)` read them. The prototype's `can('crm.write')` and `modAccess('crm')` are mapped onto these grants (`PERM_MAP`, `MOD_PERMS`). `DB.q('users')`, `DB.q('depts')` and `DB.q('companies')` come from `GET /directory`.
- `assets/js/core/notifications.js`: notifications come from the API. `notify()` and `sendExternal()` do nothing, because the backend raises notifications and sends email and SMS itself. `LINKS` maps notification link keys (`lead_id` and so on) to screen routes.

## Doing a module

1. **Loaders** go in `pages/<module>/data.js` (already created and loaded before the module's pages): `COLL.x = async () => (await API.list('/x')).map(r => ({ ...prototype field names... }))`. Find the fields the screens use with `grep -rn "DB.q('x')\|DB.get('x'" frontend` across **all** files, not only your module, because dashboards and other modules read your collections too. Keep the prototype's field names and value formats: statuses in the prototype's spelling, money in naira, dates as `YYYY-MM-DD`, times as epoch ms, people as user ids that `userName()` can resolve.
2. **NEEDS**: `NEEDS.<module> = (parts) => [...]`, listing only what the current tab needs. Records shown in a drawer may need a detail call: fetch it in the opener (`async function openX(id) { await loadXDetail(id); openDrawer(...) }`) and keep the result on the cached record.
3. **Actions**: rewrite each `ACT[...]` handler and form `onSubmit` that changed data so it calls the API through `apiAct(...)`, with `reload` naming every collection the change affects. Keep the forms, fields, buttons and wording as they are. Translate between the form values and the API's request body in the handler. When the API needs something the form does not ask for, choose a sensible default or derive it. Change the form only when there is no other way.
4. **Engine functions** (`assets/js/engine/*.js`), such as `createSale` or `confirmPayment`, are shared. Do not edit those files. If your module needs a different version, redefine the function in your `data.js` (a later declaration replaces the earlier one), and only for functions your module owns (see the brief).
5. **Not supported by the backend yet**: keep the tab and its layout. Show `notYetNote('…')` at the top of the tab, let lists be empty, and make the buttons call `notYet('…')`. Do not invent data. If the backend needs a small, clear addition to support a screen (one more field in a list query, a missing PATCH), add it to your module's controller or service, with a test.
6. **Permissions**: hide or show actions with `can()` / `perm()`, as the prototype did. The API enforces everything anyway, so a refused action shows the server's message.
7. **Check it**: build the backend, run it in demo mode, sign in as several roles, open every tab, open drawers and use the forms. There should be no console errors and no failing requests, except a 403 that the screen handles.

## Running it

```bash
npm run build && DEMO_MODE=true MFA_ENFORCE=false PORT=3000 node dist/src/main.js
# open http://localhost:3000/app/  (demo accounts are listed on the sign-in screen; password TriOP-Demo-2026!)
```

`FRONTEND_DIR=/path/to/frontend` makes the server serve the interface from another folder.
