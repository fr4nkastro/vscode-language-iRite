import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { inferFieldbusMap } from '../../src/fieldbus/inferMap';

function project(iri: string) {
	const files: Record<string, string> = { 'main.src': 'program main;\n#include a.iri\nbegin\nend;', 'a.iri': iri };
	return loadIriteProject('/p/main.src', f => files[path.basename(f)]);
}
const F = path.join('/p', 'a.iri');
const L = (...lines: string[]) => lines.join('\n');

describe('S1 init loop', () => {
	const iri = (decl: string) => L(decl, 'cN: constant integer := 8;', 'procedure P;', ' data: BusImage;', ' i: integer;', ' begin',
		'  for i := 1 to cN', '  loop', '   data[i] := 0;', '  end loop;', '  data[2] := 5;', '  r := SetImage(1, data);', ' end;');

	it('no warning, no entries from the loop, init recorded, bound taken as imageSize when no array is declared', () => {
		const out = inferFieldbusMap(project(iri('x: constant integer := 1;')));
		const p = out.ports[0];
		expect(p.warnings).toEqual([]);
		expect(p.entries.map(e => e.slot)).toEqual([2]);
		expect(p.init).toEqual({ from: 1, to: 8, location: { file: F, line: 9 } });
		expect(p.imageSize).toBe(8);
		expect(p.messages.map(m => [m.severity, m.code])).toEqual([['info', 'init-loop']]);
		expect(p.messages[0].text).toContain('slots 1..8');
	});

	it('the declared array bound wins over the loop bound', () => {
		const p = inferFieldbusMap(project(iri('type BusImage is array[16] of integer;'))).ports[0];
		expect(p.imageSize).toBe(16);
		expect(p.init?.to).toBe(8);
	});

	it('a non-constant value in the loop is not an init: slots are resolved per loop value instead', () => {
		const src = L('procedure P;', ' data: BusImage;', ' begin', '  for i := 1 to 3 loop', '   data[i] := Foo(i);', '  end loop;', '  r := SetImage(1, data);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.init).toBeUndefined();
		expect(p.entries.map(e => [e.slot, e.evidence.includes('code'), e.sourceExpr])).toEqual([[1, true, 'Foo(i)'], [2, true, 'Foo(i)'], [3, true, 'Foo(i)']]);
		expect(p.warnings).toEqual([]);
	});
});

describe('S2 bounded computed indexes', () => {
	it('assignment from constant + loop variable, comment names corroborate the slots', () => {
		const src = L(
			'cSlotBase: constant integer := 5; -- 400265 (flow2 = 6, flow3 = 7)',
			'cCount: constant integer := 3;',
			'procedure P;', ' data: BusImage;', ' begin',
			'  for k := 1 to cCount', '  loop',
			'   iSlot := cSlotBase + k - 1;',
			'   data[iSlot] := Rd(k);',
			'  end loop;',
			'  r := SetImage(1, data);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.entries.map(e => [e.slot, e.name])).toEqual([[5, 'base'], [6, 'flow2'], [7, 'flow3']]);
		for (const e of p.entries) {
			expect(e.evidence).toContain('code');
		}
		expect(p.entries[1].evidence).toContain('comment');
		expect(p.warnings).toEqual([]);
		expect(p.messages.find(m => m.code === 'index-resolved')?.severity).toBe('info');
	});

	it('the comment disagreeing with the code warns and says which slots differ', () => {
		const src = L(
			'cSlotBase: constant integer := 5; -- 400265 (flow2 = 6)',
			'procedure P;', ' data: BusImage;', ' begin',
			'  for k := 1 to 3', '  loop', '   data[cSlotBase + k - 1] := 1;', '  end loop;',
			'  r := SetImage(1, data);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.entries.map(e => e.slot)).toEqual([5, 6, 7]);
		const w = p.messages.filter(m => m.severity === 'warning');
		expect(w.map(m => m.code)).toEqual(['comment-slots-mismatch']);
		expect(w[0].text).toContain('5..6');
		expect(w[0].text).toContain('5..7');
	});

	it('a parameter takes the values of every call site (literals and constants)', () => {
		const src = L(
			'cA: constant integer := 4;',
			'procedure W(n: integer);', ' data: BusImage;', ' begin',
			'  iSlot := n + 1;', '  data[iSlot] := 1;', '  r := SetImage(1, data);', ' end;',
			'procedure Q;', ' begin', '  W(1);', '  W(cA);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.entries.map(e => e.slot)).toEqual([2, 5]);
		expect(p.warnings).toEqual([]);
	});

	it('if/elsif guards bound a variable (equality and ranges)', () => {
		const src = L(
			'procedure P(k: integer);', ' data: BusImage;', ' begin',
			'  if k = 3 then', '   data[k] := 1;',
			'  elsif k >= 6 and k <= 7 then', '   data[k] := 2;',
			'  end if;',
			'  r := SetImage(1, data);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.entries.map(e => e.slot)).toEqual([3, 6, 7]);
		expect(p.warnings).toEqual([]);
	});

	it('an unbounded variable warns with the consequence and leaves the rest of the map alone', () => {
		const src = L('procedure P;', ' data: BusImage;', ' begin', '  data[iSlot] := 1;', '  data[2] := 2;', '  r := SetImage(1, data);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.entries.map(e => e.slot)).toEqual([2]);
		expect(p.warnings).toEqual([`${F}:4: index "iSlot" is computed at run time; its slots could not be derived statically (the rest of the map is unaffected)`]);
		expect(p.messages).toEqual([{ severity: 'warning', code: 'index-unresolved', text: p.warnings[0], location: { file: F, line: 4 } }]);
	});

	it('more than 64 values is treated as unbounded', () => {
		const src = L('procedure P;', ' data: BusImage;', ' begin', '  for k := 1 to 100 loop', '   data[k] := Foo(k);', '  end loop;', '  r := SetImage(1, data);', ' end;');
		const p = inferFieldbusMap(project(src)).ports[0];
		expect(p.entries).toEqual([]);
		expect(p.warnings).toHaveLength(1);
	});
});

describe('S3 structured messages', () => {
	it('warnings are exactly the texts of severity warning; top-level messages gather every port', () => {
		const src = L('procedure P;', ' data: BusImage;', ' begin', '  data[iSlot] := 1;', '  for i := 1 to 4 loop', '   data[i] := 0;', '  end loop;', '  r := SetImage(1, data);', ' end;');
		const out = inferFieldbusMap(project(src));
		const p = out.ports[0];
		expect(p.warnings).toEqual(p.messages.filter(m => m.severity === 'warning').map(m => m.text));
		expect(out.messages!).toEqual(p.messages);
		expect(out.warnings).toEqual([]);
	});

	it('no message says "not applied" without a consequence', () => {
		const src = L('procedure P;', ' data: BusImage;', ' begin', '  data[1] := 1;', '  r := SetImage(iPort, data);', ' end;');
		const out = inferFieldbusMap(project(src), { outputType: 'int16', outputSize: 1 });
		for (const m of out.messages!) {
			expect(m.text).not.toMatch(/not applied/);
		}
	});
});
