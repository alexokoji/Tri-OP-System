/** Extra controllers and providers for the channels area (WhatsApp, Google Drive links, calls). Each is added to the application in app.module.ts. */
export const controllers: any[] = [];
export const providers: any[] = [];

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;
  grants: Record<string, Record<string, string[] | '*'>>;
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;
} = { modules: {}, grants: {} };
