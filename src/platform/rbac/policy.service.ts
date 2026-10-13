import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { Scope, SCOPE_RANK } from './catalog';

export interface ScopeSql { sql: string; params: any[] }

@Injectable()
export class PolicyService {
  scope(user: AuthUser, module: string, action: string): Scope | null {
    return user.perms[module]?.[action] ?? null;
  }
  can(user: AuthUser, module: string, action: string) { return this.scope(user, module, action) !== null; }
  require(user: AuthUser, module: string, action: string): Scope {
    const s = this.scope(user, module, action);
    if (!s) throw new ForbiddenException(`Missing permission ${module}.${action}`);
    return s;
  }

  /**
   * Row filter for a data scope. `owner` is the column holding the responsible user;
   * `dept` (optional) a column holding a department id. Parameters are numbered from `startIdx`.
   * Used by every list, search, export and dashboard query so scoped users can't see outside their scope.
   */
  scopeSql(user: AuthUser, scope: Scope, owner: string, startIdx: number, dept?: string): ScopeSql {
    switch (scope) {
      case 'company': return { sql: 'TRUE', params: [] };
      case 'own': return { sql: `${owner} = $${startIdx}`, params: [user.id] };
      case 'team': return { sql: `${owner} = ANY($${startIdx}::uuid[])`, params: [user.teamIds] };
      case 'department':
        return user.departmentId
          ? { sql: `${owner} IN (SELECT id FROM users WHERE department_id = $${startIdx})`, params: [user.departmentId] }
          : { sql: `${owner} = $${startIdx}`, params: [user.id] };
    }
  }

  static widest(a: Scope | undefined, b: Scope): Scope {
    return !a || SCOPE_RANK[b] > SCOPE_RANK[a] ? b : a;
  }
}
