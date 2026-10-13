export type Scope = 'own' | 'team' | 'department' | 'company';
export const SCOPE_RANK: Record<Scope, number> = { own: 1, team: 2, department: 3, company: 4 };

/** Permission catalog. Roles and their grants are data; this only lists what can be granted. */
export const MODULES: Record<string, string[]> = {
  inventory: ['view', 'create', 'edit', 'delete', 'reserve', 'export'],
  crm: ['view', 'create', 'edit', 'delete', 'assign', 'convert', 'export'],
  finance: ['view', 'create', 'edit', 'confirm', 'export'],
  accounting: ['view', 'create', 'post', 'close', 'reopen', 'export'],
  requisitions: ['view', 'create', 'pay'],
  tasks: ['view', 'create', 'edit', 'assign', 'delete'],
  dashboards: ['view', 'executive'],
  approvals: ['view'],
  audit: ['view', 'export'],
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
    grants: Object.fromEntries(Object.entries(MODULES).map(([m, a]) => [m, m === 'finance' ? a.filter((x) => x !== 'confirm') : a])) },
  { key: 'group_executive', name: 'Group Executive', description: 'MD / COO. Reads everything across all companies; approves high-value items.',
    requiresMfa: true, groupWide: true, scope: 'company',
    grants: { ...ALL_VIEW, crm: ['view', 'export'], inventory: ['view', 'export'], finance: ['view', 'export'], accounting: ['view', 'reopen', 'export'], audit: ['view', 'export'], integrations: ['view'], realtors: ['view', 'export'], tasks: ['view', 'create', 'edit', 'assign'] } },
  { key: 'company_executive', name: 'Company Executive', description: 'Company MD or COO. Reads everything in the company; final approvals.',
    requiresMfa: true, scope: 'company',
    grants: { ...ALL_VIEW, crm: ['view', 'export'], inventory: ['view', 'export'], finance: ['view', 'export'], accounting: ['view', 'reopen', 'export'], audit: ['view', 'export'], integrations: ['view'], realtors: ['view', 'export'], tasks: ['view', 'create', 'edit', 'assign'] } },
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
    grants: { inventory: ['view', 'create', 'edit', 'reserve', 'export'], crm: ['view'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'customer_experience', name: 'Customer Experience Officer', description: 'Client records and follow-up.',
    scope: 'company',
    grants: { crm: ['view', 'create', 'edit'], inventory: ['view'], finance: ['view'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'hr_officer', name: 'HR Officer', description: 'HR records (HR module arrives in a later phase).',
    requiresMfa: true, scope: 'company',
    grants: { tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], requisitions: ['view', 'create'] } },
  { key: 'tarp_admin', name: 'TARP Admin', description: 'Registers realtors, runs onboarding and events, approves Form C (induction).',
    scope: 'company',
    grants: { realtors: ['view', 'create', 'edit', 'induct', 'message'], tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'], crm: ['view'] } },
  { key: 'realtors_development', name: 'Realtors Development Manager', description: 'Runs recruitment campaigns, follows up stalled realtors, requests source corrections.',
    scope: 'company',
    grants: { realtors: ['view', 'create', 'edit', 'campaigns', 'correct_source', 'message', 'export'], tasks: ['view', 'create', 'edit', 'assign'], dashboards: ['view'], requisitions: ['view', 'create'], crm: ['view'] } },
  { key: 'auditor', name: 'Auditor (read-only)', description: 'Read records and audit log; export. Time-limited.',
    scope: 'company',
    grants: { ...ALL_VIEW, audit: ['view', 'export'], crm: ['view', 'export'], finance: ['view', 'export'], accounting: ['view', 'export'], realtors: ['view', 'export'] } },
  { key: 'staff', name: 'Staff', description: 'Personal dashboard, tasks and requests.',
    scope: 'own',
    grants: { tasks: ['view', 'create', 'edit'], dashboards: ['view'], requisitions: ['view', 'create'] } },
];

export const DEFAULT_PIPELINE = [
  { key: 'new', name: 'New', is_won: false, is_lost: false },
  { key: 'contacted', name: 'Contacted', is_won: false, is_lost: false },
  { key: 'inspection', name: 'Inspection', is_won: false, is_lost: false },
  { key: 'negotiation', name: 'Negotiation', is_won: false, is_lost: false },
  { key: 'reserved', name: 'Reserved', is_won: false, is_lost: false },
  { key: 'won', name: 'Won', is_won: true, is_lost: false },
  { key: 'lost', name: 'Lost', is_won: false, is_lost: true },
];

export const DEFAULT_ACCOUNTS: [string, string, string][] = [
  ['1010', 'Bank – Collections', 'asset'],
  ['1020', 'Cash on hand', 'asset'],
  ['1100', 'Client receivables', 'asset'],
  ['2100', 'Accounts payable', 'liability'],
  ['2200', 'Commissions payable', 'liability'],
  ['2300', 'VAT / WHT payable', 'liability'],
  ['3000', 'Owner\'s equity', 'equity'],
  ['4000', 'Property sales income', 'income'],
  ['4100', 'Other income (facility, consultancy, rent)', 'income'],
  ['5100', 'Realtor commission expense', 'expense'],
  ['5200', 'General & administrative expenses', 'expense'],
  ['5300', 'Marketing expenses', 'expense'],
  ['5400', 'Salaries & wages', 'expense'],
];

export const DEFAULT_POSTING_RULES: [string, string, string, string][] = [
  ['sale.created', '1100', '4000', 'Sale recognised against client receivable'],
  ['payment.confirmed', '1010', '1100', 'Confirmed client payment'],
  ['commission.approved', '5100', '2200', 'Approved realtor commission'],
  ['expense.paid', '5200', '1010', 'Expense disbursed'],
];

const NGN = 100; // kobo per naira
export const DEFAULT_CHAINS = [
  { doc_type: 'expense_requisition', min: 0, max: 1_000_000 * NGN, steps: [{ name: 'Finance review', role: 'finance_officer' }] },
  { doc_type: 'expense_requisition', min: 1_000_000 * NGN, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
  { doc_type: 'offline_payment', min: 0, max: null, steps: [{ name: 'Second officer', role: 'finance_officer' }] },
  { doc_type: 'realtor_source_correction', min: 0, max: null, steps: [{ name: 'Operations Director approval', role: 'operations_director' }] },
  { doc_type: 'manual_journal', min: 0, max: null, steps: [{ name: 'Finance review', role: 'finance_officer' }, { name: 'Executive approval', role: 'company_executive' }] },
];
