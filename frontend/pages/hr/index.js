'use strict';
/* HR and administration (M-HR) */

const hrW = () => can('hr.write') && modAccess('hr') === 'write';
const hrSens = () => can('hr.sensitive');
const LEAVE_TYPES = ['Annual', 'Sick', 'Casual', 'Compassionate', 'Maternity or paternity', 'Unpaid'];
function scopeUserIds() { const u = me(); if (can('hr.write') || can('read.all')) return coUsers().map(x => x.id); if (u.role === 'hod') return coUsers().filter(x => x.dept === u.dept || x.manager === u.id).map(x => x.id).concat([u.id]); return [u.id]; }
const HR_TABS = () => withForms(HR_TABS_BASE());
const HR_TABS_BASE = () => { const full = modAccess('hr') === 'write' || modAccess('hr') === 'read'; const t = [{ k: 'directory', l: 'Directory' }, { k: 'org', l: 'Org Chart' }, { k: 'leave', l: 'Leave' }, { k: 'attendance', l: 'Attendance' }, { k: 'loans', l: 'Loans' }]; if (full) t.push({ k: 'vault', l: 'Documents' }, { k: 'onboarding', l: 'Onboarding & Exit' }); if (hrW() && perm('hr', 'edit')) t.push({ k: 'probation', l: 'Probation' }); t.push({ k: 'announcements', l: 'Announcements' }); if (full && (hrSens() || can('audit.view'))) t.push({ k: 'payroll', l: 'Payroll' }); if (perm('exit_access', 'view')) t.push({ k: 'exit', l: 'Exit Access Control' }); return t; };

PAGES.hr = (parts, q) => {
  if (parts[0] === 'employee') return hrEmpPage(parts[1]);
  const tl = HR_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : 'directory';
  let body = ''; if (tab === 'directory') body = hrDirectory(); else if (tab === 'org') body = hrOrg(); else if (tab === 'leave') body = hrLeave(); else if (tab === 'attendance') body = hrAttendance(); else if (tab === 'vault') body = hrVault(); else if (tab === 'onboarding') body = hrOnboarding(); else if (tab === 'probation') body = hrProbation(); else if (tab === 'loans') body = hrLoans(); else if (tab === 'announcements') body = hrAnnouncements(); else if (tab === 'payroll') body = hrPayroll(); else if (tab === 'exit') body = hrExit();
  openFromQuery('e', id => openEmployee(id)); openFromQuery('l', id => ACT['loan.view']({ dataset: { id } }));
  const emps = DB.q('employees').filter(e => e.status === 'Active');
  return pplPage('pg-hr pg-hr-' + tab, pageHead({ title: 'HR', sub: `${emps.length} active staff · ${DB.q('leaves').filter(l => l.status === 'pending').length} leave requests pending`, acts: (annCan() ? `<button class="btn" data-act="ann.msg">${icon('mail', 'sm')} Send Message</button>` : '') + (hrW() ? `<button class="btn primary" data-act="emp.new">${icon('plus', 'sm')} Add employee</button>` : '') }) + seg(tl, tab, { base: 'hr' }) + insStrip('hr', tab) + body);
};
