/**
 * Mail: company email addresses used from inside Tri-OP (inbox, compose, templates). Registered in app.module.ts like the other area extensions.
 * The classes are loaded only when app.module spreads these arrays, after every other module is loaded.
 */
function lazy(load: () => any[]): any[] {
  const arr: any[] = [];
  Object.defineProperty(arr, Symbol.iterator, { value: function* () { yield* load(); } });
  return arr;
}
export const controllers: any[] = lazy(() => require('../modules/mail/mail.ext').controllers);
export const providers: any[] = lazy(() => require('../modules/mail/mail.ext').providers);

const EVERYONE = ['auditor', 'company_executive', 'customer_experience', 'customer_experience_lead', 'finance_officer', 'group_executive', 'head_of_department', 'hr_officer', 'operations_director', 'project_manager', 'property_manager', 'realtors_development', 'sales_executive', 'sales_manager', 'staff', 'super_admin', 'tarp_admin'];
const SETUP = ['company_executive', 'group_executive', 'operations_director', 'super_admin'];

/**
 * mail: view = open the mailboxes you have been given, send = write and send from them, manage = set up the mail server, mailboxes and templates.
 * Having manage does not let someone read a mailbox: only the people added to a mailbox can open it.
 */
export const permissions: {
  modules: Record<string, string[]>;
  grants: Record<string, Record<string, string[] | '*'>>;
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;
} = {
  modules: { mail: ['view', 'send', 'manage'] },
  grants: Object.fromEntries(EVERYONE.filter((k) => k !== 'auditor').map((k) => [k, { mail: SETUP.includes(k) ? ['view', 'send', 'manage'] : ['view', 'send'] }])),
  scopes: Object.fromEntries(EVERYONE.map((k) => [k, { mail: 'company' }])),
};
