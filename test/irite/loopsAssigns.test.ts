import { describe, expect, it } from 'vitest';
import { parseIriteSource } from '../../src/irite';

describe('for loops (issue #28)', () => {
	const src = [
		'procedure P;',
		'    begin',
		'        for i := 1 to g_cN',
		'        loop',
		'            data[i] := 0;',
		'        end loop;',
		'        for j := 2 to 4 by 2 loop',
		'            x := j;',
		'        end loop;',
		'        while a < 3 loop',
		'            a := a + 1;',
		'        end loop;',
		'    end;',
	].join('\n');

	it('records var, bounds and line span of each for loop; none for while', () => {
		const r = parseIriteSource(src, 'a.iri').routines[0];
		expect(r.forLoops).toEqual([
			{ var: 'i', from: '1', to: 'g_cN', line: 3, endLine: 6 },
			{ var: 'j', from: '2', to: '4', by: '2', line: 7, endLine: 9 },
		]);
	});

	it('records simple local assignments (not the for head, not fields or indexes)', () => {
		const r = parseIriteSource(src, 'a.iri').routines[0];
		expect(r.localAssigns).toEqual([
			{ target: 'x', value: 'j', line: 8 },
			{ target: 'a', value: 'a + 1', line: 11 },
		]);
	});

	it('records the enclosing conditions of an index access', () => {
		const m = parseIriteSource('procedure P;\nbegin\n if k = 3 then\n  d[k] := 1;\n end if;\n d[2] := 1;\nend;', 'a.iri');
		const acc = m.routines[0].indexAccesses!;
		expect(acc[0].conditions).toEqual(['k = 3']);
		expect('conditions' in acc[1]).toBe(false);
	});

	it('absent when the routine has none', () => {
		const r = parseIriteSource('procedure P;\nbegin\n Foo(1);\nend;', 'a.iri').routines[0];
		expect('forLoops' in r).toBe(false);
		expect('localAssigns' in r).toBe(false);
	});
});
