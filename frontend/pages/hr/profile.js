'use strict';
/* HR: the employee profile page (#/hr/employee/<id>).
   Everything a company keeps about a person: photograph, biodata, next of kin, medical, education, professional certifications
   (with the certificate itself), work history, skills, referees and any extra information. Single answers are saved as they are
   typed (autoForm, see AUTOPRE.employees in data.js); lists (education, certificates, ...) are added to, edited and removed from here. */

const EP_BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const EP_GENO = ['AA', 'AS', 'AC', 'SS', 'SC'];
const EP_TYPES = [['full_time', 'Full-time Staff'], ['hybrid', 'Hybrid Staff'], ['remote', 'Remote'], ['consultant', 'Consultant'], ['intern', 'Intern'], ['part_time', 'Part Time'], ['contract', 'Contract']];
const EP_TYPE_L = Object.fromEntries(EP_TYPES);
const EP_MARITAL = ['Single', 'Married', 'Divorced', 'Widowed', 'Separated'];

/* The kinds of list a profile keeps. f: form fields; row: how one entry reads. */
const EP_LISTS = {
  education: {
    l: 'Education', one: 'Qualification', ic: 'cap', empty: 'No education recorded yet.',
    f: [{ n: 'institution', l: 'School / Institution', req: true }, { n: 'qualification', l: 'Qualification', ph: 'e.g. B.Sc., HND, OND, WAEC', half: true }, { n: 'field', l: 'Course / Field of study', half: true }, { n: 'from_year', l: 'From (year)', ph: '2014', half: true }, { n: 'to_year', l: 'To (year)', ph: '2018', half: true }, { n: 'grade', l: 'Grade / Class' }],
    row: it => ({ title: esc([it.qualification, it.field].filter(Boolean).join(' in ') || it.institution), sub: esc([it.qualification || it.field ? it.institution : '', [it.from_year, it.to_year].filter(Boolean).join(' – '), it.grade].filter(Boolean).join(' · ')) }),
  },
  certifications: {
    l: 'Professional Certifications', one: 'Certification', ic: 'trophy', empty: 'No professional certifications recorded yet.',
    f: [{ n: 'name', l: 'Certification', req: true, ph: 'e.g. ICAN, CIPM, PMP' }, { n: 'issuer', l: 'Issued by' }, { n: 'credential_no', l: 'Certificate / Licence number', half: true }, { n: 'issued_on', l: 'Date obtained', t: 'date', half: true }, { n: 'expires_on', l: 'Expires on', t: 'date', half: true, hint: 'Leave blank if it does not expire.' }],
    row: it => ({ title: esc(it.name), sub: esc([it.issuer, it.credential_no ? 'No. ' + it.credential_no : '', it.issued_on ? 'Obtained ' + fmtDate(it.issued_on) : ''].filter(Boolean).join(' · ')) }),
  },
  work_history: {
    l: 'Work History', one: 'Job', ic: 'briefcase', empty: 'No previous jobs recorded yet.',
    f: [{ n: 'employer', l: 'Employer', req: true }, { n: 'role', l: 'Position held' }, { n: 'from', l: 'From', t: 'date', half: true }, { n: 'to', l: 'To', t: 'date', half: true }, { n: 'reason_left', l: 'Reason for leaving' }, { n: 'notes', l: 'Notes', t: 'textarea' }],
    row: it => ({ title: esc([it.role, it.employer].filter(Boolean).join(' at ')), sub: esc([[it.from, it.to].filter(Boolean).map(fmtDate).join(' – '), it.reason_left ? 'Left: ' + it.reason_left : ''].filter(Boolean).join(' · ')) }),
  },
  referees: {
    l: 'Referees', one: 'Referee', ic: 'users', empty: 'No referees recorded yet.',
    f: [{ n: 'name', l: 'Full name', req: true }, { n: 'company', l: 'Company / Organisation' }, { n: 'relationship', l: 'Relationship', half: true }, { n: 'phone', l: 'Phone', t: 'tel', half: true }, { n: 'email', l: 'Email', t: 'email' }],
    row: it => ({ title: esc(it.name), sub: esc([it.company, it.relationship, it.phone, it.email].filter(Boolean).join(' · ')) }),
  },
  custom: {
    l: 'Additional Information', one: 'Detail', ic: 'list', empty: 'Nothing added. Use this for anything else worth keeping on file: driver\'s licence, shoe size, club memberships and so on.',
    f: [{ n: 'label', l: 'What is it?', req: true, ph: 'e.g. Driver\'s licence number' }, { n: 'value', l: 'Details', t: 'textarea' }],
    row: it => ({ title: esc(it.label), sub: esc(it.value || '') }),
  },
};

const epDash = '<span class="muted">—</span>';
const epV = x => x ? esc(x) : epDash;
const epExp = d => !d ? '' : d < today() ? spill('Expired ' + fmtDate(d), 'bad') : d <= addDays(today(), 60) ? spill('Expires ' + fmtDate(d), 'warn') : spill('Valid until ' + fmtDate(d), 'mute');
const epAge = d => { if (!d) return ''; const n = Math.floor((Date.now() - Date.parse(d + 'T12:00:00')) / 31557600000); return n >= 0 && n < 120 ? n : ''; };
/* How complete the profile is, as a percentage of the things worth having on file. */
function epComplete(e) {
  const p = e.prof || {}; const has = x => (Array.isArray(x) ? x.length : String(x || '').trim()) ? 1 : 0;
  const checks = [e.photo, e.dob, e.gender, e.address, e.phone, e.email, p.marital_status, p.state_of_origin, p.nationality, e.ec_name && e.ec_phone, p.next_of_kin && p.next_of_kin.name, (p.education || []).length, (p.referees || []).length];
  if (hrSens()) checks.push(e.m_blood_group, e.m_genotype, e.nin);
  return Math.round(checks.filter(has).length / checks.length * 100);
}

const epSection = (title, ic, inner, acts = '') => card(title, inner, { ic, acts });

function epListCard(e, key, w) {
  const d = EP_LISTS[key]; const items = (e.prof && e.prof[key]) || [];
  const add = w ? `<button class="btn sm" data-act="ep.add" data-id="${e.id}" data-list="${key}">${icon('plus', 'sm')} Add ${esc(d.one)}</button>` : '';
  const rows = items.map(it => {
    const r = d.row(it); let right = '';
    if (key === 'certifications') {
      right += epExp(it.expires_on);
      if (it.file_id) right += `<button class="btn sm" data-act="file.view" data-url="/files/${esc(it.file_id)}/download" data-name="${esc(it.file_name || it.name)}" data-type="${esc(it.file_type || '')}">${icon('eye', 'sm')} View Certificate</button>`;
      if (w) right += `<button class="btn sm" data-act="ep.cert.file" data-id="${e.id}" data-item="${esc(it.id)}">${icon('upload', 'sm')} ${it.file_id ? 'Replace' : 'Attach Certificate'}</button>`;
    }
    if (w) right += `<button class="iconbtn" data-act="ep.edit" data-id="${e.id}" data-list="${key}" data-item="${esc(it.id)}" aria-label="Edit">${icon('edit', 'sm')}</button><button class="iconbtn" data-act="ep.rm" data-id="${e.id}" data-list="${key}" data-item="${esc(it.id)}" aria-label="Remove">${icon('trash', 'sm')}</button>`;
    return lrow({ ic: d.ic, title: r.title, sub: r.sub, right, cls: key === 'certifications' ? 'wrapr' : '' });
  }).join('');
  return epSection(d.l, d.ic, rows || emptyState(d.empty, d.ic), add);
}

function epTags(list, empty) { return list && list.length ? `<div class="tagrow">${list.map(x => `<span class="tag">${esc(x)}</span>`).join('')}</div>` : `<span class="muted">${esc(empty)}</span>`; }

function hrEmpPage(id) {
  const e = empRec(id);
  if (!e) return pageHead({ title: 'Employee Not Found' }) + card('', `<p>This person does not exist or you cannot see their record.</p><p style="margin-top:12px"><a class="btn" href="#/hr/directory">Back to the directory</a></p>`);
  const removed = !!e.removed; const w = hrW() && !removed, sens = hrSens(), self = e.userId && e.userId === SESS.uid, p = e.prof || {};
  const photoActs = w && !e.limited ? `<button class="btn sm" data-act="ep.photo" data-id="${id}">${icon('upload', 'sm')} ${e.photo ? 'Change Photo' : 'Upload Photo'}</button>${e.photo ? `<button class="btn sm" data-act="ep.photo.rm" data-id="${id}">${icon('trash', 'sm')} Remove Photo</button>` : ''}` : '';
  const hero = `<div class="prof-hero">${profilePic(e.name, e.photo)}<div class="who"><h2>${esc(e.name)}</h2><div class="small muted">${esc(e.title || 'No role set')}${e.no ? ' · ' + esc(e.no) : ''}${w && !e.limited && e.no !== undefined ? ` <button class="iconbtn" data-act="ep.staffid" data-id="${id}" aria-label="Edit staff ID" title="Edit staff ID">${icon('edit', 'sm')}</button>` : ''}</div>
    <div class="chips">${spill(e.dept || 'No department', 'mute')}${spill(e.status, EMP_TONE[e.status] ?? '')}${e.empStatus ? spill(EMP_STATUS[e.empStatus] || e.empStatus, EMP_STATUS_TONE[e.empStatus] || '') : ''}${e.grade ? `<span class="tag">${esc(e.grade)}</span>` : ''}${e.empType ? `<span class="tag">${esc(EP_TYPE_L[e.empType] || '')}</span>` : ''}</div>
    <div class="pacts">${annCan() && e.userId && !self ? `<button class="btn sm primary" data-act="ann.to" data-uid="${e.userId}">${icon('mail', 'sm')} Send Message</button>` : ''}${photoActs}${w && !e.limited ? `<button class="btn sm" data-act="hr.offboard" data-id="${id}">${icon('logout', 'sm')} Start Offboarding</button>${e.removalRequest ? '' : `<button class="btn sm" data-act="emp.remove" data-id="${id}">${icon('trash', 'sm')} Remove Staff</button>`}` : ''}</div></div></div>`
    + (removed ? pplNote('lock', `<b>Removed from the company</b> on ${fmtDate(isoDate(e.removedAt))}. Reason: ${esc(e.removalReason || '—')}. The login is switched off. This record is kept for reference and cannot be changed.`) : e.removalRequest ? pplNote('clock', '<b>Removal waiting for approval.</b> Nothing changes until the Operations Director and the Executive approve it. <a href="#/approvals">Open approvals</a>') : '');
  if (e.limited) return pplPage('pg-hr pg-hr-employee', pageHead({ title: esc(e.name), sub: esc(e.title || '') }) + hero + card('Role', kv([['Department', epV(e.dept)], ['Line manager', epV(userName(e.manager))]]), { ic: 'users' }) + pplNote('lock', 'The full profile is visible to HR, executives, the person and their line managers.'));

  const tiles = sgTiles([
    { cls: 'lime', ic: 'calendar', title: 'With the company', value: e.start ? epSince(e.start) : '—', sub: e.start ? 'Since ' + fmtDate(e.start) : 'No start date' },
    { ic: 'cap', title: 'Qualifications', value: (p.education || []).length + (p.certifications || []).length, sub: (p.certifications || []).length + ' professional certifications' },
    { ic: 'file', title: 'Documents', value: DB.q('vault').filter(v => v.empId === id).length, sub: 'In the document vault' },
    { cls: 'dark', ic: 'shield', title: 'Profile complete', value: epComplete(e) + '%', sub: 'Biodata, contacts and family' }
  ]);

  /* single answers: saved as typed */
  const personal = w ? autoForm('employees', id, [
    { n: 'p_title', l: 'Title', t: 'select', o: ['Mr', 'Mrs', 'Miss', 'Ms', 'Dr', 'Engr', 'Barr', 'Chief', 'Prof', 'Pastor', 'Alhaji', 'Alhaja'], half: true, blank: 'None' }, { n: 'name', l: 'Full name', half: true },
    { n: 'gender', l: 'Gender', t: 'select', o: ['Male', 'Female', 'Other'], half: true, blank: 'Not stated' }, { n: 'dob', l: 'Date of birth', t: 'date', half: true },
    { n: 'p_marital_status', l: 'Marital status', t: 'select', o: EP_MARITAL, half: true, blank: 'Not stated' }, { n: 'p_religion', l: 'Religion', half: true },
    { n: 'p_nationality', l: 'Nationality', half: true, ph: 'Nigerian' }, { n: 'p_state_of_origin', l: 'State of origin', half: true },
    { n: 'p_lga', l: 'Local government area', half: true }, { n: 'p_home_town', l: 'Home town', half: true },
    { n: 'address', l: 'Residential address', t: 'textarea' }, { n: 'phone', l: 'Phone', t: 'tel', half: true }, { n: 'p_alternate_phone', l: 'Alternative phone', t: 'tel', half: true }, { n: 'email', l: 'Personal email', t: 'email' },
    { n: 'p_about', l: 'About', t: 'textarea', ph: 'A short note about the person.' }], e) : kv([['Title', epV(p.title)], ['Gender', epV(e.gender)], ['Date of birth', e.dob ? esc(fmtDate(e.dob)) + (epAge(e.dob) !== '' ? ` <span class="muted">(${epAge(e.dob)} years)</span>` : '') : epDash], ['Marital status', epV(p.marital_status)], ['Religion', epV(p.religion)], ['Nationality', epV(p.nationality)], ['State of origin', epV(p.state_of_origin)], ['Local government', epV(p.lga)], ['Home town', epV(p.home_town)], ['Address', epV(e.address)], ['Phone', epV(e.phone)], ['Alternative phone', epV(p.alternate_phone)], ['Email', epV(e.email)], ['About', epV(p.about)]]);
  const job = w ? autoForm('employees', id + '|j', [
    { n: 'title', l: 'Role', half: true }, { n: 'dept', l: 'Department', t: 'select', o: DB.q('depts').map(d => d.name), blank: false, half: true },
    { n: 'grade', l: 'Grade', half: true }, { n: 'empType', l: 'Employment type', t: 'select', o: EP_TYPES, blank: false, half: true },
    { n: 'manager', l: 'Line manager', t: 'select', o: coUsers().map(x => [x.id, x.name]), blank: 'None', half: true }, { n: 'start', l: 'Employment start', t: 'date', half: true },
    { n: 'workLoc', l: 'Work location', half: true, ph: 'Head office, site, remote' }, { n: 'status', l: 'Status', t: 'select', blank: false, o: ['Active', 'On leave', 'Exited'], half: true }], e)
    : kv([['Role', epV(e.title)], ['Department', epV(e.dept)], ['Grade', epV(e.grade)], ['Employment type', epV(EP_TYPE_L[e.empType])], ['Line manager', epV(userName(e.manager))], ['Started', e.start ? esc(fmtDate(e.start)) : epDash], ['Work location', epV(e.workLoc)]]);
  const kin = w ? autoForm('employees', id + '|k', [{ n: 'k_name', l: 'Full name', half: true }, { n: 'k_relationship', l: 'Relationship', half: true }, { n: 'k_phone', l: 'Phone', t: 'tel', half: true }, { n: 'k_email', l: 'Email', t: 'email', half: true }, { n: 'k_address', l: 'Address', t: 'textarea' }], e)
    : kv([['Full name', epV(e.k_name)], ['Relationship', epV(e.k_relationship)], ['Phone', epV(e.k_phone)], ['Email', epV(e.k_email)], ['Address', epV(e.k_address)]]);
  const emer = w ? autoForm('employees', id + '|e', [{ n: 'ec_name', l: 'Name', half: true }, { n: 'ec_rel', l: 'Relationship', half: true }, { n: 'ec_phone', l: 'Phone', t: 'tel' }], e)
    : kv([['Name', epV(e.ec_name)], ['Relationship', epV(e.ec_rel)], ['Phone', epV(e.ec_phone)]]);
  const med = !sens ? pplEmpty('Medical details are private. They are visible only to HR and executives.', 'lock')
    : w ? autoForm('employees', id + '|m', [
      { n: 'm_blood_group', l: 'Blood group', t: 'select', o: EP_BLOOD, half: true, blank: 'Not recorded' }, { n: 'm_genotype', l: 'Genotype', t: 'select', o: EP_GENO, half: true, blank: 'Not recorded' },
      { n: 'm_allergies', l: 'Allergies', t: 'textarea' }, { n: 'm_conditions', l: 'Known medical conditions', t: 'textarea' }, { n: 'm_medications', l: 'Regular medication', t: 'textarea' }, { n: 'm_disability', l: 'Disability / special needs' },
      { n: 'm_hmo_provider', l: 'HMO provider', half: true }, { n: 'm_hmo_number', l: 'HMO number', half: true }, { n: 'm_doctor_name', l: 'Family doctor', half: true }, { n: 'm_doctor_phone', l: 'Doctor\'s phone', t: 'tel', half: true },
      { n: 'm_last_checkup', l: 'Last medical check-up', t: 'date', half: true }, { n: 'm_notes', l: 'Other notes', t: 'textarea' }], e)
    : kv([['Blood group', epV(e.m_blood_group)], ['Genotype', epV(e.m_genotype)], ['Allergies', epV(e.m_allergies)], ['Conditions', epV(e.m_conditions)], ['Medication', epV(e.m_medications)], ['HMO', epV([e.m_hmo_provider, e.m_hmo_number].filter(Boolean).join(' · '))], ['Doctor', epV([e.m_doctor_name, e.m_doctor_phone].filter(Boolean).join(' · '))]]);
  const medChips = sens && (e.m_blood_group || e.m_genotype) ? `<div class="chips" style="margin-bottom:12px">${e.m_blood_group ? spill('Blood ' + e.m_blood_group, 'bad') : ''}${e.m_genotype ? spill('Genotype ' + e.m_genotype, 'info') : ''}</div>` : '';

  const vault = DB.q('vault').filter(v => v.empId === id);
  const docs = vault.filter(v => !v.restricted || sens || self).map(v => lrow({ ic: 'file', title: esc(v.name), sub: esc(v.type || ''), right: v.expiry ? spill('Expires ' + fmtDate(v.expiry), v.expiry <= addDays(today(), 30) ? 'warn' : 'mute') : '' })).join('') || emptyState(vault.length ? 'None visible to you.' : 'No documents yet. Add them under HR > Documents.', 'file');
  const disc = (e.disciplinary || []).map(d => lrow({ ic: 'flag', tone: 'sage', title: esc(d.note), sub: fmtDate(d.date) })).join('') || emptyState('None on file.', 'check');
  const restricted = sens ? (w ? autoForm('employees', id + '|s', [{ n: 'salary', l: 'Monthly salary (₦)', t: 'money', half: true }, { n: 'nin', l: 'National ID number (NIN)', half: true }, { n: 'leaveAllow', l: 'Annual leave days', t: 'number', half: true }], e) : kv([['Salary', money(e.salary)], ['National ID', epV(e.nin)]]))
    + `<div class="pp-sub-h" style="margin-top:14px">Bank account</div>` + (e.account ? kv([['Bank', epV(e.bank)], ['Account number', '<b>' + esc(e.account) + '</b>'], ['Account name', epV(e.accountName)]]) : '<p class="small muted">No account added yet. Staff add it themselves under My Profile.</p>')
    + `<div class="pp-sub-h" style="margin-top:14px">Disciplinary record</div>${disc}${w ? `<div style="margin-top:10px"><button class="btn sm" data-act="emp.disc" data-id="${id}">${icon('plus', 'sm')} Add note</button></div>` : ''}`
    : pplEmpty('Salary, ID and disciplinary records are visible only to HR and executives.', 'lock');
  const apps = DB.q('appraisals').filter(a => a.userId === e.userId);
  const skillsEdit = w ? `<button class="btn sm" data-act="ep.skills" data-id="${id}">${icon('edit', 'sm')} Edit</button>` : '';
  const skills = `<div class="pp-sub-h">Skills</div>${epTags(p.skills, 'No skills listed.')}<div class="pp-sub-h" style="margin-top:14px">Languages</div>${epTags(p.languages, 'No languages listed.')}`;

  const left = [
    epSection('Personal Details', 'user', personal),
    epSection('Next of Kin', 'users', kin),
    epSection('Emergency Contact', 'phone', emer),
    epSection('Medical', 'shield', medChips + med),
    epListCard(e, 'referees', w),
    epListCard(e, 'custom', w),
  ];
  const right = [
    epEmploymentSection(e, w),
    epLeaveBalances(e),
    epSection('Employment', 'briefcase', job),
    epListCard(e, 'education', w),
    epListCard(e, 'certifications', w),
    epListCard(e, 'work_history', w),
    epSection('Skills & Languages', 'star', skills, skillsEdit),
    epSection('Restricted Records', 'lock', restricted),
    epSection('Documents', 'file', docs),
    epSection('Training History', 'cap', trainingHtml(e)),
    epSection('Appraisals', 'trophy', apps.map(a => lrow({ ic: 'trophy', title: esc(a.cycle), right: spill(a.status) })).join('') || emptyState('No appraisals yet.', 'trophy')),
  ];
  return pplPage('pg-hr pg-hr-employee', pageHead({ title: esc(e.name), sub: esc([e.title, e.dept].filter(Boolean).join(' · ')) }) + hero + tiles + `<div class="grid g2" style="align-items:start"><div class="stack">${left.join('')}</div><div class="stack">${right.join('')}</div></div>`);
}
/* Employment status and probation (HR), shown to anyone who may open the record. */
function epEmploymentSection(e, w) {
  if (e.prob || w) return epEmployment(e, w && !e.removed);
  const st = e.empStatus || 'confirmed';
  return epSection('Employment Status', 'shield', kv([['Status', spill(EMP_STATUS[st] || st, EMP_STATUS_TONE[st] || '')]].concat(st === 'probationary' && e.probEnd ? [['Probation ends', esc(fmtDate(e.probEnd))]] : [])));
}
/* Each leave type for this person: entitlement, used, left, and whether they qualify. */
function epLeaveBalances(e) {
  const bal = e.leaveBal; if (!bal) return '';
  const rows = bal.map(b => lrow({ ic: 'calendar', tone: b.eligible ? '' : 'sage', title: esc(b.name), sub: b.eligible ? esc((b.entitlement == null ? 'No fixed limit' : b.used + ' used' + (b.pending ? ' · ' + b.pending + ' waiting' : '') + ' of ' + b.entitlement) + (b.carried_in - b.carried_expired > 0 ? ' · ' + (b.carried_in - b.carried_expired) + ' carried over' : '')) : esc(b.eligible_reason || ''),
    right: !b.eligible ? spill('Not open yet', 'mute') : b.entitlement == null ? spill('No limit', 'mute') : `<b>${b.remaining}</b> <span class="small muted">left</span>`, cls: 'wrapr' })).join('');
  return epSection('Leave This Year', 'calendar', rows || emptyState('No leave types are set up.', 'calendar'));
}
/* years and months with the company */
const epSince = d => { const m = Math.max(0, Math.floor((Date.now() - Date.parse(d + 'T12:00:00')) / 2629800000)); return m >= 12 ? Math.floor(m / 12) + ' yr' + (m >= 24 ? 's' : '') + (m % 12 ? ' ' + (m % 12) + ' mo' : '') : m + ' mo'; };

/* ---------- photograph ---------- */
/* The staff ID is built as TR-SLS-FSTA-012 (company, department, employment type, number). HR and admin can change it to whatever that person needs. */
ACT['ep.staffid'] = async el => {
  const id = el.dataset.id, e = empRec(id); if (!e) return;
  let sug = null; try { sug = await API.get('/hr/employees/' + id + '/staff-id-suggestion'); } catch (x) { }
  openForm({ title: 'Staff ID: ' + e.name, submit: 'Save', fields: [
    { n: 'h', t: 'html', html: () => `<p class="small muted">Format: company, department, employment type, staff number, for example <b>TR-SLS-FSTA-012</b>.${sug && sug.suggested !== e.no ? ` Built from their department and employment type now, it would be <b>${esc(sug.suggested)}</b>.` : ''}</p>` },
    { n: 'no', l: 'Staff ID', req: true, v: e.no || '', hint: 'Letters, numbers and dashes. It must be different from everyone else\'s.' }],
    extra: sug && sug.suggested !== e.no ? `<button class="btn" type="button" data-act="ep.staffid.fill" data-v="${esc(sug.suggested)}">Use ${esc(sug.suggested)}</button>` : '',
    onSubmit: v => { apiAct(() => API.patch('/hr/employees/' + id, { employee_no: v.no.trim() }), { reload: ['employees'], ok: 'Staff ID updated' }); } });
};
ACT['ep.staffid.fill'] = el => { const i = document.querySelector('#overlay input[name="no"]'); if (i) { i.value = el.dataset.v; i.dispatchEvent(new Event('input', { bubbles: true })); } };
ACT['ep.photo'] = async el => {
  const id = el.dataset.id; const f = await uploadPicked(await pickFile('image/png,image/jpeg,image/gif,image/webp')); if (!f) return;
  const old = (empRec(id) || {}).photo;
  apiAct(async () => { await API.put('/hr/employees/' + id + '/photo', { file_ref: f.ref }); await loadEmployeeDetail(id); const e = empRec(id); if (e) e.photo = EMPX[id].photo; if (old) forgetImg(old); }, { reload: ['employees'], ok: 'Photo saved' });
};
ACT['ep.photo.rm'] = el => confirmDlg('Remove this employee\'s photograph?', () => {
  const id = el.dataset.id; const old = (empRec(id) || {}).photo;
  apiAct(async () => { await API.del('/hr/employees/' + id + '/photo'); await loadEmployeeDetail(id); const e = empRec(id); if (e) e.photo = ''; if (old) forgetImg(old); }, { reload: ['employees'], ok: 'Photo removed' });
}, { title: 'Remove photo', yes: 'Remove', danger: true });

/* ---------- lists ---------- */
const epSave = (id, patch, ok) => apiAct(async () => { await API.put('/hr/employees/' + id + '/profile', patch); await loadEmployeeDetail(id); }, { reload: ['employees'], ok });
const epItems = (id, key) => ((empRec(id) || {}).prof || {})[key] || [];
const epFormVals = (key, it) => { const v = {}; EP_LISTS[key].f.forEach(f => { v[f.n] = it ? (it[f.n] || '') : ''; }); return v; };
/* Keeps only what the server expects back for an item (its id, its fields and any certificate file already attached). */
const epClean = (key, it) => { const o = { id: it.id }; EP_LISTS[key].f.forEach(f => { if (it[f.n]) o[f.n] = it[f.n]; }); if (it.file_id) Object.assign(o, { file_id: it.file_id, file_name: it.file_name, file_type: it.file_type }); return o; };
ACT['ep.add'] = el => {
  const { id, list } = el.dataset; const d = EP_LISTS[list];
  openForm({ title: 'Add ' + d.one, fields: d.f, vals: epFormVals(list), onSubmit: v => { const item = {}; d.f.forEach(f => { if (v[f.n]) item[f.n] = v[f.n]; }); epSave(id, { [list]: epItems(id, list).map(x => epClean(list, x)).concat([item]) }, d.one + ' added'); } });
};
ACT['ep.edit'] = el => {
  const { id, list, item } = el.dataset; const d = EP_LISTS[list]; const cur = epItems(id, list).find(x => x.id === item); if (!cur) return;
  openForm({ title: 'Edit ' + d.one, fields: d.f, vals: epFormVals(list, cur), onSubmit: v => {
    const next = epItems(id, list).map(x => { if (x.id !== item) return epClean(list, x); const o = epClean(list, x); d.f.forEach(f => { if (v[f.n]) o[f.n] = v[f.n]; else delete o[f.n]; }); return o; });
    epSave(id, { [list]: next }, d.one + ' updated');
  } });
};
ACT['ep.rm'] = el => {
  const { id, list, item } = el.dataset; const d = EP_LISTS[list];
  confirmDlg('Remove this ' + d.one.toLowerCase() + ' from the profile?', () => epSave(id, { [list]: epItems(id, list).filter(x => x.id !== item).map(x => epClean(list, x)) }, d.one + ' removed'), { title: 'Remove ' + d.one.toLowerCase(), yes: 'Remove', danger: true });
};
/* The certificate itself: a scan or photo kept with the certification and opened in the document viewer. */
ACT['ep.cert.file'] = async el => {
  const { id, item } = el.dataset; const f = await uploadPicked(await pickFile('application/pdf,image/png,image/jpeg,image/gif,image/webp,.doc,.docx')); if (!f) return;
  const next = epItems(id, 'certifications').map(x => { const o = epClean('certifications', x); if (x.id === item) { delete o.file_id; delete o.file_name; delete o.file_type; o.file_ref = f.ref; } return o; });
  epSave(id, { certifications: next }, 'Certificate saved');
};
ACT['ep.skills'] = el => {
  const id = el.dataset.id; const p = (empRec(id) || {}).prof || {};
  openForm({ title: 'Skills & Languages', fields: [{ n: 'skills', l: 'Skills', t: 'textarea', hint: 'Separate with commas, e.g. Excel, Negotiation, AutoCAD' }, { n: 'languages', l: 'Languages spoken', t: 'textarea', hint: 'Separate with commas, e.g. English, Yoruba, Hausa' }],
    vals: { skills: (p.skills || []).join(', '), languages: (p.languages || []).join(', ') },
    onSubmit: v => { const split = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean); epSave(id, { skills: split(v.skills), languages: split(v.languages) }, 'Saved'); } });
};
