import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';

/** The pages are plain scripts that share one scope, so two files declaring the same top-level name break every page after the first one. */
describe('Frontend scripts', () => {
  it('load together without any name declared twice', () => {
    const root = join(__dirname, '..', 'frontend');
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    const srcs = [...html.matchAll(/<script[^>]+src="([^"?]+)[^"]*"/g)].map((m) => m[1]).filter((s) => !/^https?:/.test(s));
    expect(srcs.length).toBeGreaterThan(50);
    const all = srcs.map((s) => readFileSync(join(root, s), 'utf8')).join('\n;\n');
    expect(() => new Script(all, { filename: 'frontend-bundle.js' })).not.toThrow();
  });
});
