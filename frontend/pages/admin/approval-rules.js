'use strict';
/* ----- approval rules (PLT-01) ----- */
/* a chain step is 'manager' (the requester's line manager) or a role key */
const stepLbl = k => k === 'manager' ? 'Line manager' : DB.get('roles', k)?.name || STEP_LABEL[k] || capWords(k);
const STEP_ORDER = ['manager', 'head_of_department', 'sales_manager', 'customer_experience_lead', 'project_manager', 'finance_officer', 'hr_officer', 'operations_director', 'company_executive', 'group_executive'];
function admRules() {
  const rules = DB.q('rules'); const tiers = rules.reduce((n, r) => n + r.tiers.length, 0); const auto = rules.filter(r => r.tiers.some(t => !t.steps.length)).length;
  const kpis = admKpis(
    tile({ ic: 'shield', title: 'Approval chains', value: rules.length, unit: rules.length === 1 ? 'document type' : 'document types', sub: `${tiers} amount bands in total` }),
    tile({ cls: 'lime', ic: 'check', title: 'Auto-approved bands', value: rules.reduce((n, r) => n + r.tiers.filter(t => !t.steps.length).length, 0), unit: 'bands', sub: auto ? `${auto} document ${auto === 1 ? 'type has' : 'types have'} one` : 'Every band has an approver' }),
    admDark({ ic: 'users', title: 'The requester never approves their own request', sub: 'When an approver is on leave or has delegated, their delegate can act.' }));
  const chain = steps => steps.length ? steps.map((s, i) => `<span class="step"><em>${i + 1}</em>${esc(stepLbl(s))}</span>`).join(icon('chevr', 'sm')) : '<span class="pill mute">Auto-approved</span>';
  const cards = rules.map(r => {
    const name = APPROVAL_LABEL[r.type] || capWords(r.type);
    const rows = r.tiers.map(t => `<div class="lrow chainrow"><span class="band">${t.max == null ? (t.min ? 'From ' + moneyShort(t.min) : 'Any amount') : 'Up to ' + moneyShort(t.max)}</span><div class="chain">${chain(t.steps)}</div></div>`).join('');
    return `<div data-s="${esc((name + ' ' + r.type + ' ' + r.tiers.flatMap(t => t.steps.map(stepLbl)).join(' ')).toLowerCase())}">${card(esc(name), rows, { ic: 'shield', acts: perm('admin', 'manage_approvals') ? `<button class="btn sm" data-act="rule.edit" data-id="${r.id}">${icon('edit', 'sm')} Edit</button>` : '' })}</div>`;
  }).join('');
  return kpis + admNote('shield', 'Multi-step approval chains are set per document type and amount band. Each approver must be a different person from the requester.')
    + `<div class="adm-find"><label class="chip">${icon('search', 'sm')}<input type="search" placeholder="Search document types or approvers" data-adm-q="#adm-rules" aria-label="Search approval rules"></label></div>`
    + `<div class="grid g2 adm-rules" id="adm-rules" style="align-items:start">${cards || emptyState('No approval rules yet.', 'shield')}</div>`;
}
ACT['rule.edit'] = el => {
  const r = DB.get('rules', el.dataset.id); const stepOpts = [['manager', 'Line manager']].concat(DB.q('roles').filter(x => !['staff', 'super_admin', 'auditor'].includes(x.id)).map(x => [x.id, x.name]));
  openForm({ title: 'Approval rule · ' + esc(APPROVAL_LABEL[r.type] || capWords(r.type)), wide: true, fields: r.tiers.flatMap((t, i) => [{ n: 'sep' + i, t: 'sep', l: t.max == null ? 'Highest band' : 'Band ' + (i + 1) }, ...(t.max == null ? [] : [{ n: 'max' + i, l: 'Up to (₦)', t: 'money', min: 0 }]), { n: 'steps' + i, l: 'Approval steps, in order', t: 'multi', req: true, o: stepOpts }]), vals: Object.fromEntries(r.tiers.flatMap((t, i) => [['max' + i, t.max], ['steps' + i, t.steps]])), onSubmit: v => {
    const rank = k => { const i = STEP_ORDER.indexOf(k); return i < 0 ? 50 : i; };
    let min = r.tiers[0].min || 0;
    const body = r.tiers.map((t, i) => {
      const keys = (v['steps' + i] || []).slice().sort((a, b) => rank(a) - rank(b)); const old = Object.fromEntries(t.steps.map((k, j) => [k, t.raw[j]]));
      const steps = keys.map(k => old[k] || (k === 'manager' ? { name: 'Line manager', line_manager: true, role: 'hr_officer' } : { name: stepLbl(k), role: k }));
      const max = t.max == null ? null : (v['max' + i] ?? t.max); const out = { id: t.id, min_amount_kobo: kobo(min), max_amount_kobo: max == null ? null : kobo(max), steps }; if (max != null) min = max; return out;
    });
    if (body.some((b, i) => b.max_amount_kobo != null && b.max_amount_kobo <= b.min_amount_kobo)) { toast('Each band must end above the one before it.', 'warn'); return false; }
    apiAct(async () => { for (const b of body) await API.patch('/approvals/chains/' + b.id, { min_amount_kobo: b.min_amount_kobo, max_amount_kobo: b.max_amount_kobo, steps: b.steps }); }, { reload: ['rules'], ok: 'Rule saved' });
  } });
};
