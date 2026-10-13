import { parseAddress } from '../src/platform/messaging/providers';
import { escapeHtml, renderEmail, smsSegments, toSmsText } from '../src/platform/messaging/text';

describe('SMS text', () => {
  it('replaces characters that would force the expensive encoding', () => {
    expect(toSmsText('Pay ₦500,000 — due “Friday”…')).toBe('Pay N500,000 - due "Friday"...');
  });
  it('counts segments for GSM-7 and for Unicode text', () => {
    expect(smsSegments('Hello')).toEqual({ encoding: 'GSM-7', length: 5, segments: 1 });
    expect(smsSegments('a'.repeat(160)).segments).toBe(1);
    expect(smsSegments('a'.repeat(161)).segments).toBe(2);
    expect(smsSegments('a'.repeat(306)).segments).toBe(2);
    expect(smsSegments('a'.repeat(307)).segments).toBe(3);
    expect(smsSegments('Pay ₦500')).toMatchObject({ encoding: 'UCS-2', segments: 1 });
    expect(smsSegments('₦'.repeat(71)).segments).toBe(2);
    expect(smsSegments('{}')).toMatchObject({ encoding: 'GSM-7', length: 4 });          // extension characters take two places
    expect(smsSegments('')).toMatchObject({ segments: 0 });
  });
});

describe('email rendering', () => {
  it('escapes everything it was given', () => {
    const { html, text } = renderEmail({ company: 'Triconna <Real Estate>', title: 'A "quoted" <b>title</b>', body: 'Line one\nline two\n\nSecond <script>alert(1)</script> paragraph' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Line one<br>line two');
    expect(text).toContain('A "quoted" <b>title</b>');
    expect(text.split('\n')).toEqual(expect.arrayContaining(['Line one', 'line two']));
  });
  it('adds a button only for web links', () => {
    expect(renderEmail({ company: 'C', title: 'T', body: 'B', button: { label: 'Open', url: 'https://app.example.com/x?a=1&b=2' } }).html).toContain('href="https://app.example.com/x?a=1&amp;b=2"');
    const bad = renderEmail({ company: 'C', title: 'T', body: 'B', button: { label: 'Open', url: 'javascript:alert(1)' } });
    expect(bad.html).not.toContain('javascript:');
    expect(bad.text).not.toContain('javascript:');
  });
  it('parses sender addresses', () => {
    expect(parseAddress('Tri-OP <no-reply@triconna.example>')).toEqual({ name: 'Tri-OP', email: 'no-reply@triconna.example' });
    expect(parseAddress('"Triconna, Lagos" <a@b.com>')).toEqual({ name: 'Triconna, Lagos', email: 'a@b.com' });
    expect(parseAddress('a@b.com')).toEqual({ email: 'a@b.com' });
  });
  it('escapes HTML characters', () => { expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;'); });
});
