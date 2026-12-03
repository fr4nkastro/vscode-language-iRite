import { describe, expect, it } from 'vitest';
import { loadIriteProject, parseIriteSource } from '../../src/irite';

describe('constant trailing comments', () => {
	it('captures a trailing -- comment on the declaration line, absent otherwise', () => {
		const m = parseIriteSource('a : constant integer := 1; -- 400257 (x = 2)\r\nb : constant integer := 2;\n-- later\nc : constant integer := 3; (* b *)\n', 'a.iri');
		expect(m.constants.map(c => [c.name, c.comment])).toEqual([['a', '400257 (x = 2)'], ['b', undefined], ['c', undefined]]);
		expect('comment' in m.constants[1]).toBe(false);
	});
});

describe('array types', () => {
	it('records array type bounds and element type; absent when none', () => {
		const m = parseIriteSource('type BusImage is array[32] of integer;\ntype R is record\n a: integer;\nend record;', 'a.iri');
		expect(m.arrayTypes).toEqual([{ file: 'a.iri', line: 1, name: 'BusImage', bounds: '32', elementType: 'integer' }]);
		expect(parseIriteSource('a : constant integer := 1;', 'a.iri').arrayTypes).toBeUndefined();
	});
});

describe('index accesses', () => {
	const src = [
		'procedure P;',
		'    data: BusImage;',
		'    begin',
		'        data[3] := Foo(1,',
		'                       2);',
		'        x.y := data[K + 1];',
		'        if data[2] = 0 then',
		'            z := 1;',
		'        end if;',
		'    end;',
	].join('\n');

	it('records writes and reads with index, value, target and lines', () => {
		const r = parseIriteSource(src, 'a.iri').routines[0];
		expect(r.indexAccesses).toEqual([
			{ array: 'data', index: '3', line: 4, endLine: 5, write: true, value: 'Foo(1, 2)' },
			{ array: 'data', index: 'K + 1', line: 6, write: false, value: 'data[K + 1]', target: 'x.y' },
			{ array: 'data', index: '2', line: 7, write: false },
		]);
	});

	it('leaves routines without indexing untouched', () => {
		expect(parseIriteSource('procedure P;\nbegin\n  a := 1;\nend;', 'a.iri').routines[0].indexAccesses).toBeUndefined();
	});

	it('project model carries arrayTypes only when present', () => {
		const p = loadIriteProject('/m/main.src', f => (f === '/m/main.src' ? 'program main;\ntype T is array[2] of integer;\nbegin\nend;' : undefined));
		expect(p.arrayTypes?.[0].name).toBe('T');
	});
});
