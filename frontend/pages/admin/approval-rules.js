'use strict';
/* ----- approval rules (PLT-01) ----- */
/* a chain step is 'manager' (the requester's line manager) or a role key */
const stepLbl = k => k === 'manager' ? 'Line manager' : DB.get('roles', k)?.name || STEP_LABEL[k] || capWords(k);
const STEP_ORDER = ['manager', 'head_of_department', 'sales_manager', 'customer_experience_lead', 'project_manager', 'finance_officer', 'hr_officer', 'operations_director', 'company_executive', 'group_executive'];
function admRules() {
  return `<div class="alert info" style="margin-bottom:14px">${icon('shield', 'sm')}<span>Multi-step approval chains are set per document type and amount band. Each approver must be a different person from the requester. When an approver is on leave or has delegated, their delegate can act.</span></div>` + table({ id: 'rules', title: 'Approval rules', export: false, rows: () => DB.q('rules'), cols: [{ k: 'type', l: 'Document', r: r => esc(APPROVAL_LABEL[r.type] || capWords(r.type)), x: r => r.type }, { k: 'tiers', l: 'Amount bands and chain', r: r => r.tiers.map(t => `<div class="row" style="margin:3px 0"><span class="tag">${t.max == null ? (t.min ? 'From ' + moneyShort(t.min) : 'Any amount') : 'Up to ' + moneyShort(t.max)}</span> ${t.steps.map(s => spill(stepLbl(s), 'mute')).join('<span class="muted">›</span>') || '<span class="muted">Auto-approved</span>'}</div>`).join(''), x: r => r.tiers.map(t => (t.max ?? 'above') + ':' + t.steps.join('>')).join(' | ') }, { k: 'a', l: '', r: r => perm('admin', 'manage_approvals') ? `<button class="btn sm" data-act="rule.edit" data-id="${r.id}">Edit</button>` : '', x: () => '' }] });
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
