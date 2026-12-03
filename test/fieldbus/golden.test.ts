import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { inferFieldbusMap } from '../../src/fieldbus/inferMap';

/** aura-minnerals app-1280 (read-only fixture). Skipped unless FIELDBUS_GOLDEN_DIR is set. */
const DIR = process.env.FIELDBUS_GOLDEN_DIR;

describe.skipIf(!DIR)('fieldbus golden (aura app-1280)', () => {
	const project = () => loadIriteProject(path.join(DIR!, 'main.src'), p => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined));

	it('infers the 10-slot toMaster map on port 1', () => {
		const out = inferFieldbusMap(project());
		expect(out.ports).toHaveLength(1);
		const p = out.ports[0];
		expect([p.port, p.direction, p.api]).toEqual([1, 'toMaster', 'SetImage']);
		// BusImage is a built-in type in aura (no array declaration): the zero-fill loop bound (1..32) is the evidence
		expect(p.imageSize).toBe(32);
		expect(p.init).toMatchObject({ from: 1, to: 32 });
		expect(p.entries.map(e => e.name)).toEqual([
			'map_version', 'heartbeat', 'status', 'valid_mask', 'flow1', 'flow2', 'flow3', 'setpoint', 'pv_active', 'reserved',
		]);
		expect(p.entries.map(e => e.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(p.entries.map(e => e.registers.first)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(s => 400257 + 2 * (s - 1)));
		expect(p.entries.every(e => e.registers.count === 2 && e.valueType === 'int32')).toBe(true);
		// the slot comments agree with the computed addresses
		expect(p.warnings.filter(w => w.includes('comment says'))).toEqual([]);
	});

	it('flow1..flow3 are derived from code (slots 5-7); no warning for the loops', () => {
		const p = inferFieldbusMap(project()).ports[0];
		for (const n of ['flow1', 'flow2', 'flow3']) {
			const e = p.entries.find(x => x.name === n)!;
			expect(e.evidence).toContain('code');
		}
		expect(p.entries.filter(e => e.name.startsWith('flow')).map(e => e.slot)).toEqual([5, 6, 7]);
		expect(p.entries.find(e => e.slot === 6)!.evidence).toContain('comment');
		expect(p.warnings).toEqual([]);
	});
});
