import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import {
  listRevFiles,
  parseSelectRevMessage,
  renderRevSelect,
  resolveActiveRev,
  REV_SELECT_SCRIPT,
} from '../../src/revselect/revSelection';

const dir = path.join('proj');
const e = (n: string) => ({ name: n, path: path.join(dir, n) });

describe('listRevFiles', () => {
  it('keeps only .rev files (case-insensitive), main.rev first, then alphabetical', () => {
    const entries = listRevFiles(dir, () => ['zeta.rev', 'notes.txt', 'Alpha.REV', 'main.rev', 'a.rev.bak', 'main.src']);
    expect(entries).toEqual([e('main.rev'), e('Alpha.REV'), e('zeta.rev')]);
  });
  it('returns an empty list when readdir throws or nothing matches', () => {
    expect(listRevFiles(dir, () => { throw new Error('x'); })).toEqual([]);
    expect(listRevFiles(dir, () => ['a.txt'])).toEqual([]);
  });
  it('treats MAIN.REV as main', () => {
    expect(listRevFiles(dir, () => ['b.rev', 'MAIN.REV']).map((x) => x.name)).toEqual(['MAIN.REV', 'b.rev']);
  });
});

describe('resolveActiveRev', () => {
  const entries = [e('main.rev'), e('a.rev'), e('b.rev')];
  it('explicit wins', () => {
    expect(resolveActiveRev({ explicit: e('b.rev').path, saved: e('a.rev').path, entries })).toEqual({ path: e('b.rev').path, reason: 'explicit' });
  });
  it('saved wins over main when present', () => {
    expect(resolveActiveRev({ saved: e('a.rev').path, entries })).toEqual({ path: e('a.rev').path, reason: 'saved' });
  });
  it('saved match is case-insensitive and returns the listed path', () => {
    expect(resolveActiveRev({ saved: e('A.REV').path, entries })).toEqual({ path: e('a.rev').path, reason: 'saved' });
  });
  it('saved but missing falls back to main.rev', () => {
    expect(resolveActiveRev({ saved: e('gone.rev').path, entries })).toEqual({ path: e('main.rev').path, reason: 'main' });
  });
  it('saved but missing falls back to the only .rev', () => {
    expect(resolveActiveRev({ saved: e('gone.rev').path, entries: [e('x.rev')] })).toEqual({ path: e('x.rev').path, reason: 'only' });
  });
  it('asks when several and none chosen', () => {
    expect(resolveActiveRev({ entries: [e('a.rev'), e('b.rev')] })).toEqual({ reason: 'ask' });
  });
  it('none without .rev files', () => {
    expect(resolveActiveRev({ entries: [] })).toEqual({ reason: 'none' });
    expect(resolveActiveRev({ saved: 'x.rev', entries: [] })).toEqual({ reason: 'none' });
  });
});

describe('renderRevSelect', () => {
  it('renders one option per entry with the selected one marked', () => {
    const html = renderRevSelect([e('main.rev'), e('a.rev')], e('a.rev').path);
    expect(html).toContain('<select id="revSelect"');
    expect(html.match(/<option /g)).toHaveLength(2);
    expect(html).toMatch(/<option value="[^"]*a\.rev" selected>a\.rev<\/option>/);
    expect(html).not.toMatch(/main\.rev" selected/);
    expect(html).not.toContain('<script');
  });
  it('escapes names, paths and labels', () => {
    const html = renderRevSelect([{ name: 'a<"&>.rev', path: 'p/a<"&>.rev' }], undefined, { 'p/a<"&>.rev': '<b>x</b>' });
    expect(html).not.toContain('<b>');
    expect(html).toContain('a&lt;&quot;&amp;&gt;.rev');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
  it('appends the label text after the name', () => {
    const html = renderRevSelect([e('a.rev')], e('a.rev').path, { [e('a.rev').path]: 'fieldbus: slot 1' });
    expect(html).toContain('>a.rev — fieldbus: slot 1</option>');
  });
  it('renders no select when empty', () => {
    const html = renderRevSelect([], undefined);
    expect(html).not.toContain('<select');
    expect(html).not.toContain('<option');
  });
  it('exposes a script that posts selectRev', () => {
    expect(REV_SELECT_SCRIPT).toContain('revSelect');
    expect(REV_SELECT_SCRIPT).toContain('selectRev');
    expect(REV_SELECT_SCRIPT).toContain('postMessage');
  });
});

describe('parseSelectRevMessage', () => {
  it('accepts a valid message', () => {
    expect(parseSelectRevMessage({ type: 'selectRev', path: 'C:\\p\\a.rev' })).toEqual({ type: 'selectRev', path: 'C:\\p\\a.rev' });
    expect(parseSelectRevMessage({ type: 'selectRev', path: 'a.REV' })).toBeDefined();
  });
  it('rejects bad input', () => {
    for (const m of [
      undefined, null, 'x', 5, [],
      { type: 'other', path: 'a.rev' },
      { type: 'selectRev' },
      { type: 'selectRev', path: '' },
      { type: 'selectRev', path: 5 },
      { type: 'selectRev', path: 'a.txt' },
      { type: 'selectRev', path: 'a.rev', extra: 1 },
      { type: 'selectRev', path: 'a'.repeat(1021) + '.rev' },
    ]) {
      expect(parseSelectRevMessage(m)).toBeUndefined();
    }
    expect(parseSelectRevMessage({ type: 'selectRev', path: 'a'.repeat(1020) + '.rev' })).toBeDefined();
  });
});
