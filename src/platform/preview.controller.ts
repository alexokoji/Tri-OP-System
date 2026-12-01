import { Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { cfg } from '../config';
import { DEMO_PASSWORD, DEMO_USERS } from '../seed/demo.seed';
import { Public } from './auth/decorators';

/** The company preview page (at /preview; the site address itself opens the app): what's built, how to try it, and the demo logins (demo mode only). */
@ApiExcludeController()
@Controller()
export class PreviewController {
  @Public() @Get('preview') @Header('content-type', 'text/html; charset=utf-8')
  home() {
    const showDemo = cfg.demoMode && !cfg.hideDemoAccounts;
    const rows = DEMO_USERS.map((u) => `<tr><td><code>${u.email}</code></td><td>${u.name}</td><td>${u.role}</td></tr>`).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tri-OP backend preview</title>
<style>
:root{--ink:#1a1e16;--green:#008c38;--deep:#003d20;--ever:#001f10;--tea:#cbffb5;--honey:#edffea;--bg:#fcfffc;--warn:#f27718}
@media (prefers-color-scheme:dark){:root{--ink:#e8f3e8;--bg:#06130b;--honey:#0b2315;--tea:#14532d}}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 "Helvetica Neue",Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg)}
header{background:var(--ever);color:#fff;padding:28px 16px}.wrap{max-width:900px;margin:0 auto;padding:0 16px}
h1{margin:0 0 4px;font-weight:500;font-size:28px}header p{margin:0;color:#b9d8c3}
main{padding:24px 0 64px}h2{font-weight:500;font-size:20px;margin:32px 0 8px}
.card{background:var(--honey);border-radius:8px;padding:16px;margin:12px 0}
a.btn{display:inline-block;background:var(--green);color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;margin:4px 8px 4px 0}
a.btn:hover{background:var(--deep)}table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid rgba(0,0,0,.1)}
code{background:rgba(0,0,0,.07);padding:1px 5px;border-radius:4px;font-size:13px}.warn{color:var(--warn)}
ol li{margin:4px 0}.tbl{overflow-x:auto}
</style></head><body>
<header><div class="wrap"><h1>Tri-OP backend preview</h1><p>Triconna Real Estate · API only (the interface is still being designed)</p></div></header>
<main><div class="wrap">
<p>This is the live backend of the Tri-OP Management System running on synthetic data. Use the interactive API explorer to try the real endpoints with the demo accounts below.</p>
<p><a class="btn" href="/">Open the web app</a><a class="btn" href="/docs">Open the API explorer</a><a class="btn" href="/health">Health</a><a class="btn" href="/openapi.json">OpenAPI spec</a></p>
${showDemo ? '' : '<p class="warn">Demo accounts are disabled in this environment.</p>'}
<h2>What is working so far</h2>
<div class="card"><ul>
<li><b>Platform:</b> multi-company tenancy (row-level security), sign-in with 2FA, roles and permissions as data, data scopes (own / team / department / company), approvals with delegation, tamper-evident audit log, sequential numbering, notifications.</li>
<li><b>Property inventory:</b> estates → blocks → plots, status lifecycle, timed reservations that expire, no double allocation, colour-grid data.</li>
<li><b>Sales &amp; CRM:</b> lead capture (form, CSV, manual), duplicate detection, configurable pipeline, assignment rules, client 360, convert lead → sale in one step.</li>
<li><b>Finance &amp; accounting:</b> double-entry ledger, period close/lock, payments from Tri-Pay (signed, idempotent), aged receivables, collections tasks, requisitions, manual journals, trial balance, P&amp;L, balance sheet.</li>
<li><b>Dashboards &amp; tasks:</b> executive, sales and personal dashboards with click-through; tasks linked to any record.</li>
</ul></div>
<h2>Try the lead-to-ownership flow</h2>
<ol>
<li>In the explorer, <code>POST /auth/login</code> as <code>sales1@triconna.demo</code>, then click <b>Authorize</b> and paste the <code>access_token</code>.</li>
<li><code>GET /leads</code>, then <code>POST /plots/{id}/reserve</code> and <code>POST /leads/{id}/convert</code> with a plot id from <code>GET /plots?status=available</code>.</li>
<li>Log in as <code>finance1@triconna.demo</code>. Use <code>POST /integrations/tripay-mock/plan</code>, then <code>/payment</code> and <code>/confirm</code> to play the part of Tri-Pay.</li>
<li>Check <code>GET /accounting/trial-balance</code> and, as <code>coo@triconna.demo</code>, <code>GET /dashboards/executive</code>.</li>
</ol>
<h2>Demo accounts</h2>
<p>Password for all: <code>${showDemo ? DEMO_PASSWORD : '(disabled)'}</code>. Two-factor sign-in is switched off in the preview so you can log in quickly.</p>
<div class="card tbl"><table><tr><th>Email</th><th>Name</th><th>Role</th></tr>${showDemo ? rows : ''}</table></div>
<p class="warn">Preview data is synthetic and resets when the server restarts.</p>
</div></main></body></html>`;
  }
}
