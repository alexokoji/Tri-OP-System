/** Extra controllers and providers for the accounting area. Each is added to the application in app.module.ts. */
export const controllers: any[] = [];
export const providers: any[] = [];

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = { modules: {}, grants: {} };
