import { channelName, csvLine, dmKey, handlesIn, likePattern, presenceOf, preview } from '../src/modules/chat/text';

describe('chat text helpers', () => {
  it('gives two people one conversation key whichever way round', () => {
    expect(dmKey('b', 'a')).toBe(dmKey('a', 'b'));
    expect(dmKey('a', 'b')).toBe('a:b');
  });
  it('normalises channel names', () => {
    expect(channelName('  Site Visits! ')).toBe('site-visits');
    expect(channelName('Sales & Marketing / 2026')).toBe('sales-marketing-2026');
    expect(channelName('---')).toBe('');
    expect(channelName('x'.repeat(60))).toHaveLength(40);
  });
  it('finds @handles but not email addresses', () => {
    expect(handlesIn('Hi @sales1 and @Property.Mgr, mail me at a@b.com')).toEqual(['sales1', 'property.mgr']);
    expect(handlesIn('no mentions here')).toEqual([]);
    expect(handlesIn('@a too short')).toEqual([]);
  });
  it('shortens previews to one line', () => {
    expect(preview('one\n two   three')).toBe('one two three');
    expect(preview('x'.repeat(200), 10)).toBe('xxxxxxxxx…');
  });
  it('escapes LIKE wildcards', () => {
    expect(likePattern('50%_off')).toBe('%50\\%\\_off%');
  });
  it('derives presence from clock-in and activity', () => {
    const now = new Date('2026-10-13T10:00:00Z'), recent = new Date('2026-10-13T09:59:00Z'), stale = new Date('2026-10-13T09:30:00Z');
    expect(presenceOf({ tracked: true, clockedIn: false, lastSeen: recent, now })).toBe('offline');
    expect(presenceOf({ tracked: true, clockedIn: true, lastSeen: recent, now })).toBe('online');
    expect(presenceOf({ tracked: true, clockedIn: true, lastSeen: stale, now })).toBe('away');
    expect(presenceOf({ tracked: true, clockedIn: true, lastSeen: null, now })).toBe('away');
    expect(presenceOf({ tracked: false, clockedIn: false, lastSeen: recent, now })).toBe('online');
    expect(presenceOf({ tracked: false, clockedIn: false, lastSeen: stale, now })).toBe('offline');
  });
  it('quotes CSV fields and defuses formulas', () => {
    expect(csvLine(['a', 'say "hi"', null, 3])).toBe('"a","say ""hi""","",\"3\"');
    expect(csvLine(['=SUM(A1)', '+1'])).toBe(`"'=SUM(A1)","'+1"`);
  });
});
