/** Extra controllers and providers for the platform area. Each is added to the application in app.module.ts. They are filled in by ./platform.register (see there). */
export const controllers: any[] = [];
export const providers: any[] = [];

const DATA_ALL = ['export', 'import', 'migrate', 'integrity', 'bin', 'merge', 'backup'];

/** New permission modules for this area and the grants each role gets (merged into the permission catalog). */
export const permissions: {
  modules: Record<string, string[]>;                                    // module -> actions that exist
  grants: Record<string, Record<string, string[] | '*'>>;               // role key -> module -> actions granted
  scopes?: Record<string, Record<string, 'own' | 'team' | 'department' | 'company'>>;   // role key -> module -> data scope (default: the role's own scope)
} = {
  modules: {
    documents: ['view', 'issue', 'templates', 'void'],
    scheduled_reports: ['view', 'manage'],
    data: DATA_ALL,
  },
  grants: {
    super_admin: { documents: ['view', 'templates', 'void'], scheduled_reports: ['view', 'manage'], data: DATA_ALL },
    group_executive: { documents: ['view'], scheduled_reports: ['view', 'manage'], data: ['export', 'integrity'] },
    company_executive: { documents: ['view'], scheduled_reports: ['view', 'manage'], data: ['export', 'integrity'] },
    operations_director: { documents: ['view', 'issue'], scheduled_reports: ['view'] },
    auditor: { documents: ['view'], data: ['export', 'integrity'] },
    finance_officer: { documents: ['view', 'issue'] },
    sales_manager: { documents: ['view', 'issue'] },
    sales_executive: { documents: ['view', 'issue'] },
    property_manager: { documents: ['view', 'issue'] },
    customer_experience: { documents: ['view', 'issue'] },
    customer_experience_lead: { documents: ['view', 'issue'] },
  },
  scopes: {
    sales_manager: { documents: 'team' },
    sales_executive: { documents: 'own' },
  },
};
