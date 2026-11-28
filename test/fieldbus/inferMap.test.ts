import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { inferFieldbusMap } from '../../src/fieldbus/inferMap';

/** One-file project: `a.iri` is included from a minimal main.src. */
function project(iri: string) {
	const files: Record<string, string> = { 'main.src': 'program main;\n#include a.iri\nbegin\nend;', 'a.iri': iri };
	return loadIriteProject('/p/main.src', f => files[path.basename(f)]);
}

const HEAD = [
	'type BusImage is array[32] of integer;',
	'cPort: constant integer := 1;',
	'cSlotA: constant integer := 1; -- 400257',
	'cSlotMapVersion: constant integer := 2;  -- 400259 (second = 3)',
].join('\n');

describe('inferFieldbusMap', () => {
	it('literal slots: SetImage is toMaster, int32, 2 registers per slot, base 400257 flagged as assumption', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' r: SysCode;', ' begin', '  data[1] := 5;', '  data[3] := Foo(2);', '  r := SetImage(1, data);', ' end;'].join('\n');
		const out = inferFieldbusMap(project(iri));
		expect(out.ports).toHaveLength(1);
		const p = out.ports[0];
		expect([p.port, p.direction, p.api]).toEqual([1, 'toMaster', 'SetImage']);
		expect(p.entries.map(e => [e.name, e.slot, e.valueType, e.registers, e.sourceExpr, e.location.line])).toEqual([
			['slot1', 1, 'int32', { first: 400257, count: 2 }, '5', 5],
			['slot3', 3, 'int32', { first: 400261, count: 2 }, 'Foo(2)', 6],
		]);
		expect(p.entries[0].evidence).toEqual(expect.arrayContaining(['code', 'assumption']));
		expect(p.entries[0].location.file.endsWith('a.iri')).toBe(true);
	});

	it('constant slots resolve through the project constants; comments give the base and extra slots', () => {
		const iri = [HEAD, 'procedure P;', ' data: BusImage;', ' begin', '  data[cSlotA] := 1;', '  data[cSlotMapVersion] := 7;', '  r := SetImage(cPort, data);', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri)).ports[0];
		expect(p.port).toBe(1);
		expect(p.imageSize).toBe(32);
		const byName = (n: string) => p.entries.find(e => e.name === n)!;
		expect(byName('map_version')).toMatchObject({ slot: 2, registers: { first: 400259, count: 2 }, sourceExpr: '7' });
		expect(byName('map_version').evidence).toEqual(expect.arrayContaining(['code', 'constant', 'comment']));
		expect(byName('map_version').evidence).not.toContain('assumption');
		expect(byName('map_version').comment).toBe('400259 (second = 3)');
		// "second = 3" in the comment names an extra slot that the code does not write
		expect(byName('second')).toMatchObject({ slot: 3, registers: { first: 400261, count: 2 }, evidence: ['comment'] });
		expect(p.warnings).toEqual([]);
	});

	it('SetImageReal gives real32', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' begin', '  data[1] := 1.5;', '  r := SetImageReal(1, data);', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri)).ports[0];
		expect([p.api, p.direction, p.entries[0].valueType, p.entries[0].registers.count]).toEqual(['SetImageReal', 'toMaster', 'real32', 2]);
	});

	it('GetImage is fromMaster, entries come from reads, no address without config', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' begin', '  r := GetImage(2, data);', '  iCmd := data[4];', '  Do(data[5]);', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri)).ports[0];
		expect([p.port, p.direction, p.api]).toEqual([2, 'fromMaster', 'GetImage']);
		expect(p.entries.map(e => [e.name, e.slot, e.sourceExpr, e.registers])).toEqual([
			['iCmd', 4, 'data[4]', { first: undefined, count: 2 }],
			['slot5', 5, 'data[5]', { first: undefined, count: 2 }],
		]);
	});

	it('GetImageReal is real32 fromMaster', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' begin', '  r := GetImageReal(1, data);', '  x := data[1];', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri)).ports[0];
		expect([p.api, p.direction, p.entries[0].valueType]).toEqual(['GetImageReal', 'fromMaster', 'real32']);
	});

	it('variable index warns and is not guessed', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' begin', '  data[iSlot] := 1;', '  data[2] := 2;', '  r := SetImage(1, data);', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri)).ports[0];
		expect(p.entries.map(e => e.slot)).toEqual([2]);
		expect(p.warnings).toHaveLength(1);
		expect(p.warnings[0]).toContain('a.iri:4');
		expect(p.warnings[0]).toContain('iSlot');
	});

	it('unresolved port warns and yields port null', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' begin', '  data[1] := 1;', '  r := SetImage(iPort, data);', ' end;'].join('\n');
		const out = inferFieldbusMap(project(iri));
		expect(out.ports[0].port).toBeNull();
		expect(out.ports[0].warnings.join('\n')).toContain('iPort');
	});

	it('comment address that disagrees with the computed one warns', () => {
		const iri = ['cSlotA: constant integer := 1; -- 400257', 'cSlotB: constant integer := 2; -- 400260', 'procedure P;', ' data: BusImage;', ' begin', '  data[cSlotA] := 1;', '  data[cSlotB] := 2;', '  r := SetImage(1, data);', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri)).ports[0];
		expect(p.warnings).toHaveLength(1);
		expect(p.warnings[0]).toContain('a.iri:2');
		expect(p.warnings[0]).toContain('400260');
		expect(p.warnings[0]).toContain('400259');
	});

	it('card config drives count and base, replacing the assumption; output size is checked', () => {
		const iri = ['procedure P;', ' data: BusImage;', ' begin', '  data[1] := 1;', '  data[3] := 2;', '  r := SetImage(1, data);', ' end;'].join('\n');
		const p = inferFieldbusMap(project(iri), { outputType: 'int16', outputSize: 2, registerBase: 400001, swap: 'Byte' }).ports[0];
		expect(p.entries.map(e => e.registers)).toEqual([{ first: 400001, count: 1 }, { first: 400003, count: 1 }]);
		expect(p.entries[0].evidence).toContain('cardConfig');
		expect(p.entries[0].evidence).not.toContain('assumption');
		expect(p.warnings.join('\n')).toContain('outputSize');
		expect(p.swap).toBe('Byte');
	});

	it('no BusImage calls: no ports', () => {
		expect(inferFieldbusMap(project('procedure P;\nbegin\n  a := 1;\nend;'))).toEqual({ ports: [], warnings: [], messages: [] });
	});

	it('two ports / directions give separate maps', () => {
		const iri = ['procedure P;', ' a: BusImage;', ' b: BusImage;', ' begin', '  a[1] := 1;', '  r := SetImage(1, a);', '  r := GetImage(1, b);', '  x := b[1];', ' end;'].join('\n');
		const out = inferFieldbusMap(project(iri));
		expect(out.ports.map(p => [p.port, p.direction, p.entries.length])).toEqual([[1, 'toMaster', 1], [1, 'fromMaster', 1]]);
	});
});
