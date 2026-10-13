export type Audience = { type: 'all' } | { type: 'departments'; ids: string[] } | { type: 'roles'; keys: string[] } | { type: 'users'; ids: string[] };
export interface Person { id: string; department_id: string | null; roles: string[] }

/** Whether a person belongs to a cohort. */
export function inAudience(a: Audience | null | undefined, p: Person): boolean {
  if (!a || a.type === 'all') return true;
  if (a.type === 'departments') return !!p.department_id && a.ids.includes(p.department_id);
  if (a.type === 'roles') return p.roles.some((r) => a.keys.includes(r));
  return a.ids.includes(p.id);
}
