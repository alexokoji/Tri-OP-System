import { randomInt } from 'crypto';

export interface BankQuestion { id: string; kind: 'mcq' | 'multi' | 'short'; prompt: string; options: { key: string; text: string }[] | null; correct: string[] | null; points: number; explanation?: string | null }
export interface DrawnQuestion extends BankQuestion { }

/** Fisher-Yates with a cryptographic source, so a draw cannot be predicted from earlier ones. */
export function shuffle<T>(items: T[], rnd: (n: number) => number = randomInt): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Randomly draws `count` questions from a bank, and optionally shuffles the options of each. */
export function draw(bank: BankQuestion[], count: number, shuffleOptions: boolean, rnd?: (n: number) => number): DrawnQuestion[] {
  if (bank.length < count) throw new RangeError(`The bank has only ${bank.length} active questions; ${count} are needed`);
  return shuffle(bank, rnd).slice(0, count).map((q) => ({ ...q, options: q.options && shuffleOptions ? shuffle(q.options, rnd) : q.options }));
}

/** The question as the person taking the test sees it: no answer key, no explanation. */
export const forTaker = ({ correct, explanation, ...q }: DrawnQuestion) => q;

const norm = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map(String).sort();

/** Marks one answer. Single and multiple choice are all-or-nothing; short answers need a person (returns null). */
export function markAnswer(q: DrawnQuestion, answer: unknown): number | null {
  if (q.kind === 'short') return null;
  const given = norm(answer), want = norm(q.correct);
  return given.length === want.length && given.every((g, i) => g === want[i]) ? q.points : 0;
}

export interface Marked { marks: Record<string, number>; pending: string[]; score: number; max: number }

/** Auto-marks everything that can be, keeping any marks a person has already given for short answers. */
export function markAttempt(questions: DrawnQuestion[], answers: Record<string, unknown>, manual: Record<string, number> = {}): Marked {
  const marks: Record<string, number> = {}; const pending: string[] = [];
  for (const q of questions) {
    const auto = markAnswer(q, answers[q.id]);
    if (auto !== null) marks[q.id] = auto;
    else if (manual[q.id] !== undefined) marks[q.id] = manual[q.id];
    else if (answers[q.id] === undefined || String(answers[q.id]).trim() === '') marks[q.id] = 0;      // an unanswered short answer needs no marker
    else pending.push(q.id);
  }
  return { marks, pending, score: Object.values(marks).reduce((n, v) => n + v, 0), max: questions.reduce((n, q) => n + q.points, 0) };
}

export const pct = (score: number, max: number) => (max ? Math.round((score / max) * 1000) / 10 : 0);
