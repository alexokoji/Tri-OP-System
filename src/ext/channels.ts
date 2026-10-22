/**
 * Extra controllers and providers for the channels area (WhatsApp, Google Drive links, calls). Each is added to the application in app.module.ts.
 *
 * The permission catalog imports this file, and the services import the permission catalog, so the classes are loaded only when app.module
 * spreads these arrays (every other module is loaded by then). Loading them here at the top would leave the services holding half-loaded imports.
 */
function lazy(load: () => any[]): any[] {
  const arr: any[] = [];
  Object.defineProperty(arr, Symbol.iterator, { value: function* () { yield* load(); } });
  return arr;
}
export const controllers: any[] = lazy(() => require('../platform/channels/channels.ext').controllers);
export const providers: any[] = lazy(() => require('../platform/channels/channels.ext').providers);

/**
 * New permission modules for this area and the grants each role gets (merged into the permission catalog).
 * The channels area adds none: sending WhatsApp to a client needs crm.edit and reading the conversation crm.view; to a realtor, realtors.message
 * and realtors.view; Drive links follow the record they hang off (crm, inventory, hr.documents, projects, cx); calls need chat.view; the
 * integration status, templates and test sends need admin.manage_settings.
 */
export const permissions: {
  modules: Record<string, string[]>;
  grants: Record<string, Record<string, string[] | '*'>>;
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;
} = { modules: {}, grants: {} };
