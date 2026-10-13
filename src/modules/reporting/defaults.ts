import { Section } from './form';

export interface TemplateDef {
  key: string; name: string; description: string; cadence: 'weekly' | 'monthly' | 'quarterly' | 'annual';
  due_days_after: number; reviewer: 'line_manager' | 'department_head' | 'company_executive'; sections: Section[];
}

const DECLARATION: Section = { type: 'declaration', key: 'declaration', title: 'Declaration', text: 'I confirm that the information in this report is accurate and complete to the best of my knowledge.' };

/** The weekly, monthly and annual departmental reports as they exist on paper today (TR-OPS-REG-001). */
export const DEFAULT_REPORT_TEMPLATES: TemplateDef[] = [
  {
    key: 'weekly_department', name: 'Weekly departmental report', description: 'What the department did this week, how last week\'s items went, and what is planned next.',
    cadence: 'weekly', due_days_after: 1, reviewer: 'line_manager',
    sections: [
      { type: 'followups', key: 'followups', title: 'Follow-up on last week\'s items', help: 'Every open item from last week, with where it stands now.' },
      { type: 'text', key: 'achievements', title: 'Achievements this week', required: true, max_length: 4000 },
      { type: 'figures', key: 'figures', title: 'Figures', rows: [
        { key: 'tasks_completed', label: 'Tasks completed', unit: 'count', source: 'tasks_completed', basis: 'department' },
        { key: 'task_on_time', label: 'Tasks finished by their due date', unit: 'percent', source: 'task_on_time', basis: 'department' },
        { key: 'overdue_tasks', label: 'Tasks overdue now', unit: 'count', source: 'overdue_tasks', basis: 'department' },
        { key: 'attendance', label: 'Staff punctuality', unit: 'percent', source: 'attendance_punctuality', basis: 'department' },
        { key: 'meetings_held', label: 'Meetings held', unit: 'count' },
      ] },
      { type: 'text', key: 'challenges', title: 'Challenges and support needed', max_length: 4000 },
      { type: 'text', key: 'next_week', title: 'Plans for next week', required: true, max_length: 4000 },
      DECLARATION,
    ],
  },
  {
    key: 'monthly_department', name: 'Monthly departmental report', description: 'The month\'s results against plan, with figures, risks and requests.',
    cadence: 'monthly', due_days_after: 3, reviewer: 'line_manager',
    sections: [
      { type: 'followups', key: 'followups', title: 'Follow-up on last month\'s items' },
      { type: 'text', key: 'summary', title: 'Summary of the month', required: true, max_length: 6000 },
      { type: 'figures', key: 'figures', title: 'Figures', rows: [
        { key: 'tasks_completed', label: 'Tasks completed', unit: 'count', source: 'tasks_completed', basis: 'department' },
        { key: 'task_on_time', label: 'Tasks finished by their due date', unit: 'percent', source: 'task_on_time', basis: 'department' },
        { key: 'overdue_tasks', label: 'Tasks overdue now', unit: 'count', source: 'overdue_tasks', basis: 'department' },
        { key: 'attendance', label: 'Staff punctuality', unit: 'percent', source: 'attendance_punctuality', basis: 'department' },
        { key: 'hours_logged', label: 'Hours logged on tasks and projects', unit: 'hours', source: 'time_logged', basis: 'department' },
        { key: 'budget_spent', label: 'Budget spent (₦, in kobo)', unit: 'kobo', required: true },
      ] },
      { type: 'text', key: 'risks', title: 'Risks and challenges', max_length: 4000 },
      { type: 'text', key: 'requests', title: 'Requests to management', max_length: 4000 },
      { type: 'text', key: 'next_month', title: 'Plans for next month', required: true, max_length: 4000 },
      DECLARATION,
    ],
  },
  {
    key: 'annual_department', name: 'Annual departmental report', description: 'The financial year in review, lessons learned and the plan and budget for the next.',
    cadence: 'annual', due_days_after: 30, reviewer: 'company_executive',
    sections: [
      { type: 'text', key: 'review', title: 'Review of the year', required: true, max_length: 10000 },
      { type: 'text', key: 'achievements', title: 'Major achievements', required: true, max_length: 6000 },
      { type: 'text', key: 'lessons', title: 'Lessons learned', max_length: 6000 },
      { type: 'figures', key: 'figures', title: 'Year in figures', rows: [
        { key: 'tasks_completed', label: 'Tasks completed', unit: 'count', source: 'tasks_completed', basis: 'department' },
        { key: 'budget_spent', label: 'Budget spent (₦, in kobo)', unit: 'kobo', required: true },
        { key: 'budget_requested', label: 'Budget requested for next year (₦, in kobo)', unit: 'kobo', required: true },
        { key: 'headcount_needed', label: 'Additional headcount needed', unit: 'count' },
      ] },
      { type: 'text', key: 'plan', title: 'Plan for the coming year', required: true, max_length: 10000 },
      DECLARATION,
    ],
  },
];
