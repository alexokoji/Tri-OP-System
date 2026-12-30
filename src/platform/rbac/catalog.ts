import { permissions as permFinance } from '../../ext/finance';
import { permissions as permAccounting } from '../../ext/accounting';
import { permissions as permInventory } from '../../ext/inventory';
import { permissions as permPlatform } from '../../ext/platform';
import { permissions as permPeople } from '../../ext/people';
import { permissions as permGrowth } from '../../ext/growth';
import { permissions as permChannels } from '../../ext/channels';
import { permissions as permWorkspace } from '../../ext/workspace';
import { permissions as permMail } from '../../ext/mail';
import { permissions as permMarketing } from '../../ext/marketing';
import { permissions as permZoho } from '../../ext/zoho';
export type Scope = 'own' | 'team' | 'department' | 'company';
export const SCOPE_RANK: Record<Scope, number> = { own: 1, team: 2, department: 3, company: 4 };

/** Permission catalog. Roles and their grants are data; this only lists what can be granted. */
export const MODULES: Record<string, string[]> = {
  inventory: ['view', 'create', 'edit', 'delete', 'reserve', 'export'],
  crm: ['view', 'create', 'edit', 'delete', 'assign', 'convert', 'export'],
  finance: ['view', 'create', 'edit', 'confirm', 'export'],
  accounting: ['view', 'create', 'post', 'close', 'reopen', 'export'],
  requisitions: ['view', 'create', 'pay'],
  suppliers: ['view', 'propose', 'create', 'edit', 'delete', 'approve', 'suspend'],
  tasks: ['view', 'create', 'edit', 'assign', 'delete'],
  projects: ['view', 'create', 'edit', 'manage', 'report'],
  time: ['log', 'view'],
  performance: ['view', 'set_targets', 'enter_actuals', 'manage'],
  reports: ['view', 'submit', 'review', 'manage'],
  learning: ['view', 'grade', 'results', 'manage'],
  chat: ['view', 'announce', 'manage'],
  files: ['upload', 'manage'],
  dashboards: ['view', 'executive'],
  approvals: ['view'],
  audit: ['view', 'export'],
  hr: ['view', 'create', 'edit', 'view_sensitive', 'documents', 'manage_leave', 'announce', 'payroll'],
  leave: ['apply', 'view'],
  attendance: ['clock', 'view'],
  cx: ['view', 'create', 'edit', 'assign', 'manage', 'export'],
  realtors: ['view', 'create', 'edit', 'induct', 'campaigns', 'correct_source', 'message', 'export'],
  integrations: ['view', 'manage'],
  admin: ['manage_users', 'manage_roles', 'manage_approvals', 'manage_settings', 'manage_companies', 'run_jobs'],
};

type Grant = Record<string, string[] | '*'>;
export interface RoleDef {
  key: string; name: string; description: string;
  requiresMfa?: boolean; groupWide?: boolean;
  /** module -> actions (or '*'), with the data scope applied to all of them unless overridden below */
  grants: Grant; scope: Scope; scopeOverrides?: Record<string, Scope>;
}

const ALL_VIEW: Grant = {
  inventory: ['view'], crm: ['view'], finance: ['view'], accounting: ['view'], requisitions: ['view'],
  tasks: ['view'], dashboards: ['view', 'executive'], approvals: ['view'],
};

export const DEFAULT_ROLES: RoleDef[] = [
  { key: 'super_admin', name: 'Super Admin', description: 'System administrator (IT). Configuration, users, roles, integrations. No business approvals.',
    requiresMfa: true, groupWide: true, scope: 'company',
    grants: Object.fromEntries(Object.entries(MODULES).map(([m, a]) => [m, m === 'finance' ? a.filter((x) => x !== 'confirm') : m === 'suppliers' ? a.filter((x) => x !== 'approve') : m === 'hr' ? a.filter((x) => !['view_sensitive', 'payroll'].includes(x)) : m === 'performance' || m === 'reports' || m === 'learning' ? ['manage'] : m === 'chat' ? ['view', 'manage'] : a])) },
  { key: 'group_executive', name: 'Group Executive', description: 'MD / COO. Reads everything across all companies; approves high-value items.',
    requiresMfa: true, groupWide: true, scope: 'company',
    grants: { ...ALL_VIEW, crm: ['view', 'export'], inventory: ['view', 'create', 'edit', 'delete', 'export'], finance: ['view', 'export'], accounting: ['view', 'reopen', 'export'], audit: ['view', 'export'], integrations: ['view'], realtors: ['view', 'export'], tasks: ['view', 'create', 'edit', 'assign'] } },
  { key: 'company_executive', name: 'Company Executive', description: 'Company MD or COO. Reads everything in the company; final approvals.',
    requiresMfa: true, scope: 'company',
    grants: { ...ALL_VIEW, crm: ['view', 'export'], inventory: ['view', 'create', 'edit', 'delete', 'export'], finance: ['view', 'export'], accounting: ['view', 'reopen', 'export'], audit: ['view', 'export'], integrations: ['view'], realtors: ['view', 'export'], tasks: ['view', 'create', 'edit', 'assign'] } },
  { key: 'operations_director', name: 'Operations Director', description: 'Approves realtor commissions and source corrections.',
    requiresMfa: true, scope: 'company',
    grants: { ...ALL_VIEW, crm: ['view', 'export'], inventory: ['view'], finance: ['view'], realtors: ['view', 'export'], tasks: ['view', 'create', 'edit', 'assign'] } },
  { key: 'head_of_department', name: 'Head of Department', description: 'Department dashboard; approves the team\'s requests.',
    scope: 'department',
    grants: { crm: ['view'], inventory: ['view'], tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], approvals: ['view'], requisitions: ['view', 'create'] } },
  { key: 'finance_officer', name: 'Finance Officer', description: 'Raises invoices, confirms payments, posts expenses.',
    requiresMfa: true, scope: 'company',
    grants: { finance: ['view', 'create', 'edit', 'confirm', 'export'], accounting: ['view', 'create', 'post', 'close', 'export'], requisitions: ['view', 'pay'], inventory: ['view'], crm: ['view'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], approvals: ['view'] } },
  { key: 'sales_manager', name: 'Sales Manager', description: 'Oversees the sales team, pipeline and targets.',
    scope: 'team', scopeOverrides: { inventory: 'company' },
    grants: { crm: ['view', 'create', 'edit', 'assign', 'convert', 'export'], inventory: ['view', 'reserve'], tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], approvals: ['view'], requisitions: ['view', 'create'] } },
  { key: 'sales_executive', name: 'Sales Executive', description: 'Manages assigned leads and clients.',
    scope: 'own', scopeOverrides: { inventory: 'company' },
    grants: { crm: ['view', 'create', 'edit', 'convert'], inventory: ['view', 'reserve'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'property_manager', name: 'Property Manager', description: 'Manages the property inventory and inspections.',
    scope: 'company',
    grants: { inventory: ['view', 'create', 'edit', 'delete', 'reserve', 'export'], crm: ['view'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'customer_experience', name: 'Customer Experience Officer', description: 'Client records and follow-up.',
    scope: 'company',
    grants: { crm: ['view', 'create', 'edit'], inventory: ['view'], finance: ['view'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'hr_officer', name: 'HR Officer', description: 'Employee records, documents, leave, attendance, announcements and payroll inputs.',
    requiresMfa: true, scope: 'company',
    grants: { tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'customer_experience_lead', name: 'Head of Customer Experience', description: 'Supervises tickets and SLA; receives escalations; manages categories and SLA policies.',
    scope: 'company',
    grants: { cx: ['view', 'create', 'edit', 'assign', 'manage', 'export'], crm: ['view', 'edit'], inventory: ['view'], finance: ['view'], tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], approvals: ['view'], requisitions: ['view', 'create'] } },
  { key: 'project_manager', name: 'Project Manager', description: 'Plans and delivers internal projects; manages templates; sees delivery reports.',
    scope: 'company',
    grants: { projects: ['view', 'create', 'edit', 'manage', 'report'], tasks: ['view', 'create', 'edit', 'assign', 'delete'], inventory: ['view'], crm: ['view'], dashboards: ['view'], requisitions: ['view', 'create'], approvals: ['view'] } },
  { key: 'marketing_manager', name: 'Marketing Manager', description: 'Plans and runs marketing campaigns, tracks spend, leads and return on spend, and works with Sales.',
    scope: 'company',
    grants: { crm: ['view', 'create', 'edit', 'export'], inventory: ['view'], tasks: ['view', 'create', 'edit', 'assign'], projects: ['view'], dashboards: ['view'], requisitions: ['view', 'create'], files: ['upload'], realtors: ['view'] } },
  { key: 'tarp_admin', name: 'TARP Admin', description: 'Registers realtors, runs onboarding and events, approves Form C (induction).',
    scope: 'company',
    grants: { realtors: ['view', 'create', 'edit', 'induct', 'message'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'], crm: ['view'] } },
  { key: 'realtors_development', name: 'Realtors Development Manager', description: 'Runs recruitment campaigns, follows up stalled realtors, requests source corrections.',
    scope: 'company',
    grants: { realtors: ['view', 'create', 'edit', 'campaigns', 'correct_source', 'message', 'export'], tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], requisitions: ['view', 'create'], crm: ['view'] } },
  { key: 'auditor', name: 'Auditor (read-only)', description: 'Read records and audit log; export. Time-limited.',
    scope: 'company',
    grants: { ...ALL_VIEW, audit: ['view', 'export'], crm: ['view', 'export'], finance: ['view', 'export'], accounting: ['view', 'export'], realtors: ['view', 'export'], reports: ['view'] } },
  { key: 'staff', name: 'Staff', description: 'Personal dashboard, tasks and requests.',
    scope: 'own',
    grants: { tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
];

// Everyone who works for the company can apply for leave and clock in; what they can see is limited by scope.
// HR sees all employee records; executives also see protected data; everyone else sees their own scope only.
(() => {
  const HR_FULL = ['view', 'create', 'edit', 'view_sensitive', 'documents', 'manage_leave', 'announce', 'payroll'];
  for (const r of DEFAULT_ROLES) {
    if (r.key === 'super_admin' || r.key === 'auditor') continue;
    const wide = ['group_executive', 'company_executive', 'hr_officer'].includes(r.key);
    r.grants = {
      ...r.grants,
      leave: ['apply', 'view'], attendance: ['clock', 'view'],
      hr: r.key === 'hr_officer' ? HR_FULL : wide ? ['view', 'view_sensitive'] : ['view'],
      ...(r.key === 'hr_officer' ? { approvals: ['view'] } : {}),
    };
    if (!wide && r.scope === 'company') r.scopeOverrides = { ...r.scopeOverrides, leave: 'own', attendance: 'own', hr: 'own' };
    // Projects and time: everyone sees the projects they belong to and logs their own time; leads and managers see more.
    const OPS: Record<string, { projects: string[]; time: string[]; time_scope?: Scope }> = {
      group_executive: { projects: ['view', 'report'], time: ['log', 'view'] }, company_executive: { projects: ['view', 'report'], time: ['log', 'view'] },
      operations_director: { projects: ['view', 'report'], time: ['log', 'view'] }, head_of_department: { projects: ['view', 'create', 'edit', 'report'], time: ['log', 'view'] },
      sales_manager: { projects: ['view', 'create', 'edit', 'report'], time: ['log', 'view'] }, project_manager: { projects: ['view', 'create', 'edit', 'manage', 'report'], time: ['log', 'view'], time_scope: 'team' },
      hr_officer: { projects: ['view'], time: ['log', 'view'] }, customer_experience_lead: { projects: ['view', 'create', 'edit', 'report'], time: ['log', 'view'] },
    };
    const ops = OPS[r.key] ?? { projects: ['view'], time: ['log', 'view'] };
    r.grants = { ...r.grants, projects: ops.projects, time: ops.time };
    const wideOps = ['group_executive', 'company_executive', 'operations_director', 'project_manager', 'hr_officer'].includes(r.key);
    if (r.scope === 'company' && !wideOps) r.scopeOverrides = { ...r.scopeOverrides, projects: 'own', time: 'own' };
    if (ops.time_scope) r.scopeOverrides = { ...r.scopeOverrides, time: ops.time_scope };
    // Performance: everyone sees their own scorecard; managers see and set targets for their people; HR runs the library.
    const PERF: Record<string, string[]> = {
      hr_officer: ['view', 'set_targets', 'enter_actuals', 'manage'], company_executive: ['view', 'set_targets'], group_executive: ['view'], operations_director: ['view'],
      head_of_department: ['view', 'set_targets', 'enter_actuals'], sales_manager: ['view', 'set_targets', 'enter_actuals'], customer_experience_lead: ['view', 'set_targets', 'enter_actuals'],
    };
    r.grants = { ...r.grants, performance: PERF[r.key] ?? ['view'] };
    if (r.scope === 'company' && !['group_executive', 'company_executive', 'hr_officer', 'operations_director'].includes(r.key)) {
      r.scopeOverrides = { ...r.scopeOverrides, performance: r.key === 'customer_experience_lead' ? 'department' : 'own' };
    }
    // Departmental reports: everyone may be asked for one; managers review their people's; executives and Operations see and configure all.
    const REP: Record<string, string[]> = {
      group_executive: ['view', 'review'], company_executive: ['view', 'review', 'manage'], operations_director: ['view', 'review', 'manage'], hr_officer: ['view', 'submit'], auditor: ['view'],
      head_of_department: ['view', 'submit', 'review'], sales_manager: ['view', 'submit', 'review'], customer_experience_lead: ['view', 'submit', 'review'],
    };
    r.grants = { ...r.grants, reports: REP[r.key] ?? ['view', 'submit'] };
    if (r.scope === 'company' && !['group_executive', 'company_executive', 'hr_officer', 'operations_director', 'auditor'].includes(r.key)) {
      r.scopeOverrides = { ...r.scopeOverrides, reports: r.key === 'customer_experience_lead' ? 'department' : 'own' };
    }
    // Learning & development: HR runs it; everyone learns; managers and executives see their people's results.
    const LND: Record<string, string[]> = {
      hr_officer: ['view', 'grade', 'results', 'manage'], group_executive: ['view', 'results'], company_executive: ['view', 'results'], operations_director: ['view', 'results'],
      head_of_department: ['view', 'results'], sales_manager: ['view', 'results'], customer_experience_lead: ['view', 'results'],
    };
    r.grants = { ...r.grants, learning: LND[r.key] ?? ['view'] };
    if (r.scope === 'company' && !['group_executive', 'company_executive', 'hr_officer', 'operations_director'].includes(r.key)) {
      r.scopeOverrides = { ...r.scopeOverrides, learning: r.key === 'customer_experience_lead' ? 'department' : 'own' };
    }
    r.grants = { ...r.grants, files: ['upload'] };          // everyone can upload; only IT (all actions) sees storage use and can delete
    // Team chat: every member of staff chats; management announces; HR administers (export, retention, access).
    const CHAT: Record<string, string[]> = { hr_officer: ['view', 'announce', 'manage'], group_executive: ['view', 'announce'], company_executive: ['view', 'announce'], operations_director: ['view', 'announce'] };
    r.grants = { ...r.grants, chat: CHAT[r.key] ?? ['view'] };
    // Customer experience: the CX team works every ticket; sales, property and finance staff raise and follow their own.
    const CX: Record<string, string[]> = {
      customer_experience: ['view', 'create', 'edit', 'assign', 'export'], customer_experience_lead: ['view', 'create', 'edit', 'assign', 'manage', 'export'],
      group_executive: ['view', 'export'], company_executive: ['view', 'export'], operations_director: ['view'], head_of_department: ['view', 'create'],
      sales_manager: ['view', 'create', 'edit'], sales_executive: ['view', 'create'], property_manager: ['view', 'create', 'edit'], finance_officer: ['view', 'create', 'edit'],
    };
    if (CX[r.key]) {
      r.grants = { ...r.grants, cx: CX[r.key] };
      if (!['customer_experience', 'customer_experience_lead', 'group_executive', 'company_executive', 'operations_director'].includes(r.key) && r.scope === 'company') r.scopeOverrides = { ...r.scopeOverrides, cx: 'own' };
    }
  }
})();

// Permissions declared by the area extensions (src/ext/*.ts) join the catalog and the default roles here.
for (const x of [permFinance, permAccounting, permInventory, permPlatform, permPeople, permGrowth, permChannels, permWorkspace, permMail, permMarketing, permZoho]) {
  Object.assign(MODULES, x.modules);
  for (const r of DEFAULT_ROLES) {
    const g = x.grants[r.key]; if (g) r.grants = { ...r.grants, ...g };
    const sc = x.scopes?.[r.key]; if (sc) r.scopeOverrides = { ...r.scopeOverrides, ...sc };
  }
}

/**
 * Suppliers (vendors) are their own permission group so each step can be switched on or off per role in Admin → Roles.
 * Starting point: anyone who could see accounting sees suppliers; anyone who could raise a requisition can propose one;
 * Finance runs them and approves them; the executives can approve in Finance's place (for example when the finance officer is away).
 * Super Admin manages suppliers but, like every business approval, does not approve them.
 */
for (const r of DEFAULT_ROLES) {
  if (r.key === 'super_admin') continue;
  const g = r.grants; const has = (m: string, a: string) => g[m] === '*' || (Array.isArray(g[m]) && (g[m] as string[]).includes(a));
  const sup = new Set<string>();
  if (has('accounting', 'view')) sup.add('view');
  if (has('requisitions', 'create')) sup.add('propose');
  if (r.key === 'finance_officer') ['view', 'create', 'edit', 'delete', 'approve', 'suspend'].forEach((a) => sup.add(a));
  if (r.key === 'group_executive' || r.key === 'company_executive') { sup.add('view'); sup.add('approve'); }
  if (sup.size) g.suppliers = [...sup];
}

export const DEFAULT_PIPELINE = [
  { key: 'new', name: 'New', is_won: false, is_lost: false },
  { key: 'contacted', name: 'Contacted', is_won: false, is_lost: false },
  { key: 'inspection', name: 'Inspection', is_won: false, is_lost: false },
  { key: 'negotiation', name: 'Negotiation', is_won: false, is_lost: false },
  { key: 'reserved', name: 'Reserved', is_won: false, is_lost: false },
  { key: 'won', name: 'Won', is_won: true, is_lost: false },
  { key: 'lost', name: 'Lost', is_won: false, is_lost: true },
];

/**
 * The starter chart of accounts (accounting specification 6.3): code, name, type, sub-type, control account (only its own screens post to it), bank group.
 * Cost of sales (5xxx) and operating expenses (6xxx) are expense accounts told apart by sub-type, so reports can group them.
 */
export const DEFAULT_ACCOUNTS: [string, string, string, string, boolean?, string?][] = [
  ['1010', 'Moniepoint – Operations (main)', 'asset', 'bank', false, 'operations'], ['1011', 'Fidelity – Sub-operations', 'asset', 'bank', false, 'sub_operations'], ['1012', 'GTBank – Savings', 'asset', 'bank', false, 'savings'],
  ['1013', 'Wema – Investments', 'asset', 'bank', false, 'investments'], ['1014', 'Providus – Development', 'asset', 'bank', false, 'development'], ['1050', 'Petty Cash – Head Office', 'asset', 'cash'],
  ['1100', 'Trade Receivables – Clients', 'asset', 'receivable', true], ['1110', 'Staff Advances', 'asset', 'receivable'],
  ['1200', 'Inventory – Plots Held for Sale', 'asset', 'inventory', true], ['1210', 'Estate Development in Progress', 'asset', 'inventory'],
  ['1300', 'Prepayments', 'asset', 'prepayment'], ['1320', 'Input VAT', 'asset', 'tax'],
  ['1500', 'Land & Buildings (own use)', 'asset', 'fixed_asset', true], ['1510', 'Motor Vehicles', 'asset', 'fixed_asset', true], ['1520', 'Office Equipment, Furniture & Computers', 'asset', 'fixed_asset', true],
  ['1590', 'Accumulated Depreciation', 'asset', 'accumulated_depreciation', true],
  ['2010', 'Trade Payables – Suppliers', 'liability', 'payable', true], ['2020', 'Accrued Expenses', 'liability', 'accrual'], ['2030', 'Customer Deposits & Instalments', 'liability', 'customer_deposit'],
  ['2040', 'Realtor Commission Payable', 'liability', 'payable'], ['2050', 'Staff Reimbursements Payable', 'liability', 'payable'], ['2060', 'Net Salaries Payable', 'liability', 'payable'], ['2070', 'Landlord Payable – Land Remittances', 'liability', 'payable'],
  ['2100', 'VAT Payable', 'liability', 'tax'], ['2110', 'WHT Payable', 'liability', 'tax'], ['2120', 'PAYE Payable', 'liability', 'tax'], ['2130', 'Pension Payable', 'liability', 'tax'], ['2140', 'Income Tax Payable', 'liability', 'tax'],
  ['2500', 'Bank Loan – Long Term', 'liability', 'loan'],
  ['3010', 'Share Capital', 'equity', 'capital'], ['3020', 'Retained Earnings', 'equity', 'retained_earnings'], ['3900', 'Opening Balance Equity (temporary)', 'equity', 'opening_balance'],
  ['4010', 'Sales – Plots & Land', 'income', 'sales'], ['4020', 'Sales – Houses', 'income', 'sales'], ['4030', 'Documentation & Survey Fees', 'income', 'other_income'], ['4040', 'Interest Income', 'income', 'other_income'],
  ['4050', 'Rental Income', 'income', 'other_income'], ['4090', 'Gain on Disposal of Assets', 'income', 'other_income'],
  ['5010', 'Cost of Plots Sold', 'expense', 'cost_of_sales'], ['5020', 'Cost of Houses Sold', 'expense', 'cost_of_sales'],
  ['6010', 'Salaries & Staff Costs', 'expense', 'operating_expense'], ['6020', 'Employer Pension', 'expense', 'operating_expense'], ['6030', 'Realtor Commissions', 'expense', 'operating_expense'],
  ['6100', 'Marketing & Events', 'expense', 'operating_expense'], ['6200', 'Rent, Utilities & Office', 'expense', 'operating_expense'], ['6210', 'Electricity, Diesel & Utilities', 'expense', 'operating_expense'],
  ['6300', 'Transport & Travel', 'expense', 'operating_expense'], ['6400', 'Professional & Legal Fees', 'expense', 'operating_expense'], ['6500', 'Printing & Stationery', 'expense', 'operating_expense'],
  ['6700', 'Depreciation', 'expense', 'operating_expense'], ['6800', 'Bank Charges', 'expense', 'operating_expense'],
  ['8100', 'Finance Costs (loan interest)', 'expense', 'finance_cost'], ['8200', 'Income Tax Expense', 'expense', 'income_tax'],
];

export const DEFAULT_POSTING_RULES: [string, string, string, string][] = [
  ['sale.created', '1100', '4010', 'Sale recognised against client receivable'],
  ['payment.confirmed', '1010', '1100', 'Confirmed client payment'],
  ['commission.approved', '6030', '2040', 'Approved realtor commission'],
  ['expense.paid', '6200', '1010', 'Expense disbursed'],
];

const NGN = 100; // kobo per naira
export const DEFAULT_CHAINS = [
  // Specification 8.1 (sample bands; Finance can change them in Admin): up to ₦200,000, then up to ₦1,000,000, then above. A kobo is added so a figure equal to a limit stays in the lower band.
  { doc_type: 'expense_requisition', min: 0, max: 200_000 * NGN + 1, steps: [{ name: 'Head of Department', line_manager: true, role: 'head_of_department' }, { name: 'Accountant', role: 'finance_officer' }] },
  { doc_type: 'expense_requisition', min: 200_000 * NGN + 1, max: 1_000_000 * NGN + 1, steps: [{ name: 'Head of Department', line_manager: true, role: 'head_of_department' }, { name: 'Accountant', role: 'finance_officer' }, { name: 'Head of Operations', role: 'operations_director' }] },
  { doc_type: 'expense_requisition', min: 1_000_000 * NGN + 1, max: null, steps: [{ name: 'Head of Department', line_manager: true, role: 'head_of_department' }, { name: 'Accountant', role: 'finance_officer' }, { name: 'Managing Director', role: 'company_executive' }] },
  { doc_type: 'offline_payment', min: 0, max: null, steps: [{ name: 'Second officer', role: 'finance_officer' }] },
  { doc_type: 'realtor_source_correction', min: 0, max: null, steps: [{ name: 'Operations Director approval', role: 'operations_director' }] },
  { doc_type: 'leave_request', min: 0, max: null, steps: [{ name: 'Line manager', line_manager: true, role: 'hr_officer' }] },
  { doc_type: 'leave_request_extended', min: 0, max: null, steps: [{ name: 'Line manager', line_manager: true, role: 'hr_officer' }, { name: 'HR', role: 'hr_officer' }] },
  { doc_type: 'employee_loan', min: 0, max: null, steps: [{ name: 'HR review', role: 'hr_officer' }, { name: 'Finance review', role: 'finance_officer' }, { name: 'Management approval', role: 'company_executive' }] },
  { doc_type: 'employee_confirmation', min: 0, max: null, steps: [{ name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'timesheet', min: 0, max: null, steps: [{ name: 'Line manager', line_manager: true, role: 'hr_officer' }] },
  { doc_type: 'attendance_correction', min: 0, max: null, steps: [{ name: 'Line manager', line_manager: true, role: 'hr_officer' }] },
  { doc_type: 'employee_removal', min: 0, max: null, steps: [{ name: 'Operations Director approval', role: 'operations_director' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'payroll_run', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'manual_journal', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
];

export const DEFAULT_LEAVE_TYPES: [string, string, number | null, boolean][] = [
  ['annual', 'Annual leave', 20, true],
  ['sick', 'Sick leave', 12, true],
  ['maternity', 'Maternity leave', 90, true],
  ['paternity', 'Paternity leave', 10, true],
  ['compassionate', 'Compassionate leave', 5, true],
  ['study', 'Study leave', 5, true],
  ['unpaid', 'Unpaid leave', null, false],
];

/** Leave types reserved for confirmed staff until HR changes it in the console. */
export const CONFIRMED_ONLY_LEAVE = ['annual', 'maternity', 'paternity', 'study'];

export const DEFAULT_TICKET_CATEGORIES: [string, string, string, string][] = [
  ['payment', 'Payments and receipts', 'high', 'finance_officer'],
  ['allocation', 'Allocation and documents', 'normal', 'customer_experience'],
  ['site', 'Site visit and inspection', 'normal', 'property_manager'],
  ['complaint', 'Complaint', 'high', 'customer_experience'],
  ['account', 'Account and KYC', 'normal', 'customer_experience'],
  ['enquiry', 'General enquiry', 'low', 'customer_experience'],
];

/** [priority, first response minutes, resolution minutes, business hours only] */
export const DEFAULT_SLA: [string, number, number, boolean][] = [
  ['urgent', 15, 240, false],
  ['high', 60, 540, true],
  ['normal', 240, 1620, true],
  ['low', 480, 3240, true],
];

export const DEFAULT_CHECKLISTS = {
  onboarding: [
    { title: 'Prepare contract and collect signed copy', owner: 'hr', due_days: 1 },
    { title: 'Collect ID, certificates and guarantor forms', owner: 'hr', due_days: 3 },
    { title: 'Create Tri-OP login and email account', owner: 'it', due_days: 1 },
    { title: 'Issue laptop and set up workstation', owner: 'it', due_days: 2 },
    { title: 'Add to payroll and collect bank details', owner: 'finance', due_days: 5 },
    { title: 'Welcome meeting and 30-day plan', owner: 'line_manager', due_days: 2 },
  ],
  offboarding: [
    { title: 'Exit interview and clearance form', owner: 'hr', due_days: 3 },
    { title: 'Disable accounts and collect devices', owner: 'it', due_days: 1 },
    { title: 'Final pay, loans and deductions', owner: 'finance', due_days: 5 },
    { title: 'Handover of work and open tasks', owner: 'line_manager', due_days: 3 },
  ],
};
