import { detect, fileIdOf, safeName } from '../src/platform/files/sniff';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n');
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]);
const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]);

describe('file type detection', () => {
  it('accepts documents and images whose contents and extension agree', () => {
    expect(detect(pdf, 'Contract.PDF')).toEqual({ type: 'application/pdf', ext: 'pdf' });
    expect(detect(png, 'a.png')?.type).toBe('image/png');
    expect(detect(jpg, 'a.jpeg')?.type).toBe('image/jpeg');
    expect(detect(Buffer.from('GIF89a......'), 'a.gif')?.type).toBe('image/gif');
    expect(detect(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'a.webp')?.type).toBe('image/webp');
    expect(detect(zip, 'sheet.xlsx')?.type).toContain('spreadsheetml');
    expect(detect(zip, 'memo.docx')?.type).toContain('wordprocessingml');
    expect(detect(zip, 'photos.zip')?.type).toBe('application/zip');
    expect(detect(ole, 'old.doc')?.type).toBe('application/msword');
    expect(detect(Buffer.from('name,amount\nA,1\n'), 'list.csv')?.type).toBe('text/csv');
    expect(detect(Buffer.from('Naira ₦ and ñ'), 'note.txt')?.type).toBe('text/plain');
  });
  it('refuses a file that pretends to be something else', () => {
    expect(detect(pdf, 'photo.png')).toBeNull();
    expect(detect(png, 'doc.pdf')).toBeNull();
    expect(detect(zip, 'run.exe')).toBeNull();
    expect(detect(Buffer.from('MZ\x90\x00'), 'setup.exe')).toBeNull();
    expect(detect(Buffer.from('MZ\x90\x00 pretend text'), 'setup.txt')).toBeNull();      // binary content in a .txt
    expect(detect(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0]), 'prog.txt')).toBeNull();
  });
  it('refuses anything a browser could run', () => {
    expect(detect(Buffer.from('<html><script>alert(1)</script></html>'), 'page.html')).toBeNull();
    expect(detect(Buffer.from('<svg onload="alert(1)"/>'), 'logo.svg')).toBeNull();
    expect(detect(Buffer.from('#!/bin/sh\nrm -rf /'), 'run.sh')).toBeNull();
    expect(detect(Buffer.from('alert(1)'), 'x.js')).toBeNull();
    expect(detect(Buffer.from('<script>'), 'x.txt')?.type).toBe('text/plain');          // plain text is served as plain text, never rendered
    expect(detect(Buffer.alloc(0), 'empty.pdf')).toBeNull();
  });
  it('makes file names safe', () => {
    expect(safeName('C:\\Users\\me\\..\\evil.pdf')).toBe('evil.pdf');
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('na"me<>|?.png')).toBe('na_me____.png');
    expect(safeName('   ')).toBe('file');
    expect(safeName('.hidden')).toBe('hidden');
    expect(safeName('a'.repeat(300) + '.pdf')).toHaveLength(150);
    expect(safeName('a'.repeat(300) + '.pdf').endsWith('.pdf')).toBe(true);
    expect(safeName('line\nbreak.pdf')).toBe('line_break.pdf');
  });
  it('recognises file references', () => {
    expect(fileIdOf('file:6f1c0b52-1d9e-4b53-9f3a-0a1b2c3d4e5f')).toBe('6f1c0b52-1d9e-4b53-9f3a-0a1b2c3d4e5f');
    expect(fileIdOf('https://example.com/x.pdf')).toBeNull();
    expect(fileIdOf('file:../../etc/passwd')).toBeNull();
    expect(fileIdOf(undefined)).toBeNull();
  });
});
