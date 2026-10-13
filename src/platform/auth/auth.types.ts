import { Scope } from '../rbac/catalog';

export interface AuthUser {
  id: string;
  companyId: string;        // the company this request acts in
  homeCompanyId: string;
  email: string;
  fullName: string;
  departmentId: string | null;
  roles: string[];
  perms: Record<string, Record<string, Scope>>;   // module -> action -> widest scope
  teamIds: string[];        // self + direct and indirect reports
  groupWide: boolean;
  mfaPending?: boolean;     // limited token: only 2FA enrolment endpoints accepted
}
