import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { parseRev } from '../../src/rev';
import { revFixture, v310Lines } from '../rev/fieldbusFixtures';
import { parseFieldbusMessage } from '../../src/fieldbusview/messages';
import { buildFieldbusView } from '../../src/fieldbusview/model';
import { renderFieldbusHtml } from '../../src/fieldbusview/html';
import { renderProbe } from '../../src/fieldbusview/probeView';
import { planProbe, runProbe } from '../../src/modbus/probe';
import type { ReadOptions, ReadResult } from '../../src/modbus/client';

const IRI = [
	'type BusImage is array[32] of integer;',
	'cSlotA: constant integer := 1; -- 400257',
	'cSlotB: constant integer := 2;',
	'procedure P;', ' data: BusImage;', ' begin', '  data[cSlotA] := 1;', '  data[cSlotB] := 2;', '  r := SetImage(1, data);', ' end;',
].join('\n');
const project = () => {
	const files: Record<string, string> = { 'main.src': 'program main;\n#include a.iri\nbegin\nend;', 'a.iri': IRI };
	return loadIriteProject('/p/main.src', f => files[path.basename(f)]);
};
const rev = (over: Record<string, string> = {}) => parseRev(Buffer.from(revFixture({ assembly: 'rev1280.v310.dll', fb: v310Lines(3, over) }), 'latin1').toString('utf8'));
const opts = { nonce: 'abc', cspSource: 'vscode-webview:' };
const view = (over: Record<string, string> = {}) => buildFieldbusView(project(), rev(over), 3);
const section = (h: string, id: string) => h.slice(h.indexOf(`id="${id}"`)).split('</section>')[0];

const probeMsg = { type: 'probeSize', host: '10.0.0.5', port: 502, unitId: 1, timeoutMs: 2000, side: 'output', fn: 3, addressMode: 'modicon', base: 400257, valueType: 'INT32', size: 20 };

describe('parseFieldbusMessage probeSize', () => {
	it('accepts a valid message', () => {
		expect(parseFieldbusMessage(probeMsg)).toMatchObject(probeMsg);
		expect(parseFieldbusMessage({ ...probeMsg, side: 'input', fn: 4, addressMode: 'zero', base: 0 })).toMatchObject({ side: 'input', fn: 4, base: 0 });
	});
	it.each([
		['extra key', { extra: 1 }], ['swap key', { swap: 'None' }], ['bad side', { side: 'both' }], ['fn 5', { fn: 5 }], ['fn 6', { fn: 6 }],
		['bad mode', { addressMode: 'hex' }], ['negative base', { base: -1 }], ['zero base > 65535', { addressMode: 'zero', base: 65536 }],
		['base > 999999', { base: 1000000 }], ['float base', { base: 1.5 }], ['unknown type', { valueType: 'FLOAT' }], ['size 0', { size: 0 }],
		['size 65536', { size: 65536 }], ['string size', { size: '20' }], ['bad host', { host: 'a b' }], ['port 0', { port: 0 }], ['timeout 5', { timeoutMs: 5 }],
	])('rejects %s', (_n, over) => {
		expect(parseFieldbusMessage({ ...probeMsg, ...over })).toBeUndefined();
	});
	it('rejects a missing field', () => {
		const rest: Record<string, unknown> = { ...probeMsg };
		delete rest.size;
		expect(parseFieldbusMessage(rest)).toBeUndefined();
	});
	it('PRESERVE: existing messages still parse', () => {
		expect(parseFieldbusMessage({ type: 'stop' })).toEqual({ type: 'stop' });
		expect(parseFieldbusMessage({ type: 'readOnce', host: 'h', port: 502, unitId: 1, timeoutMs: 2000 })).toMatchObject({ type: 'readOnce' });
	});
});

describe('buildFieldbusView messages / sizes', () => {
	it('exposes card messages, size interpretations and the comparison with the map', () => {
		const v = view({ 'FB.INPUT.SIZE': '20', 'FB.OUTPUT.SIZE': '20' });
		expect(v.cardMessages.some(m => m.severity === 'info')).toBe(true);
		const out = v.sizeInterpretations.find(s => s.side === 'output')!;
		expect(out.asElements).toEqual({ elements: 20, registers: 40 });
		expect(out.asRegisters.registers).toBe(20);
		expect(v.sizeVsMap).toHaveLength(1);
		expect(v.sizeVsMap[0]).toMatchObject({ side: 'output', span: { slots: 2, registers: 4 } });
		expect(v.sizeVsMap[0].asElements.status).toBe('spare');
	});
	it('suggests the first toMaster register as the probe base', () => {
		expect(view().probeBase).toBe(400257);
	});
	it('no card: no card messages, no sizes', () => {
		const v = buildFieldbusView(project(), undefined);
		expect(v.cardMessages).toEqual([]);
		expect(v.sizeInterpretations).toEqual([]);
		expect(v.sizeVsMap).toEqual([]);
	});
});

describe('renderFieldbusHtml messages', () => {
	it('groups map messages by severity with clickable locations and shows the init loop as info', () => {
		const v = view();
		v.map.messages = [
			{ severity: 'warning', code: 'index-unresolved', text: 'index "iSlot" is computed at run time <b>', location: { file: '/p/a.iri', line: 200 } },
			{ severity: 'info', code: 'x', text: 'just so you know' },
		];
		v.map.ports[0].init = { from: 1, to: 16, location: { file: '/p/a.iri', line: 180 } };
		const map = section(renderFieldbusHtml(v, opts), 'map');
		expect(map).toContain('class="msgs warn"');
		expect(map).toContain('class="msgs info"');
		expect(map).toContain('data-file="/p/a.iri" data-line="200">a.iri:200</a>');
		expect(map).not.toContain('<b>');
		expect(map).toContain('slots 1..16');
		expect(map).toContain('data-line="180"');
		expect(map.indexOf('class="msgs warn"')).toBeLessThan(map.indexOf('class="msgs info"'));
	});
	it('falls back to raw warnings when messages are absent', () => {
		const v = view();
		v.map.messages = undefined;
		v.map.warnings = ['old warning'];
		for (const p of v.map.ports) { p.messages = []; p.warnings = ['port warning']; }
		const h = renderFieldbusHtml(v, opts);
		expect(h).toContain('old warning');
		expect(h).toContain('port warning');
	});
	it('card section shows the card messages', () => {
		const v = view();
		const card = section(renderFieldbusHtml(v, opts), 'card');
		expect(card).toContain('class="msgs info"');
		expect(v.cardMessages.length).toBeGreaterThan(0);
	});
});

describe('renderFieldbusHtml size table', () => {
	it('shows stored, as elements, as registers and the comparison, never choosing', () => {
		const h = section(renderFieldbusHtml(view({ 'FB.INPUT.SIZE': '20', 'FB.OUTPUT.SIZE': '20' }), opts), 'card');
		expect(h).toContain('id="sizeOutput"');
		expect(h).toContain('id="sizeInput"');
		expect(h).toContain('INT32');
		expect(h).toContain('as elements');
		expect(h).toContain('as registers');
		expect(h).toContain('20 elements');
		expect(h).toContain('40 registers');
		expect(h).toContain('20 registers');
		expect(h).toContain('10 elements');
		expect(h).toContain('36 spare');
		expect(h).toContain('16 spare');
		expect(h).toContain('unconfirmed');
		expect(h).toContain('card setting is unchanged');
	});
	it('shows overflow', () => {
		const h = section(renderFieldbusHtml(view({ 'FB.OUTPUT.SIZE': '1' }), opts), 'card');
		expect(h).toContain('overflow by 2');
		expect(h).toContain('overflow by 3');
	});
});

describe('probe control', () => {
	it('is in the live section, prefilled, read only (no write controls)', () => {
		const h = renderFieldbusHtml(view({ 'FB.OUTPUT.SIZE': '20' }), opts);
		const live = section(h, 'live');
		expect(live).toContain('Probe size unit');
		expect(live).toContain('data-act="probeSize"');
		expect(live).toContain('id="pside"');
		expect(live).toContain('id="pmode"');
		expect(live).toContain('id="pbase"');
		expect(live).toContain('value="400257"');
		expect(live).toContain('id="probeResult"');
		expect(live).not.toMatch(/data-act="(?!readOnce|poll|stop|readRange|probeSize)/);
		expect(h).not.toMatch(/writeRegister|writeSingle|FC0?5|FC0?6|FC1[56]/i);
	});
});

const exc = (code: number): ReadResult => ({ ok: false, error: { kind: 'exception', code, name: code === 2 ? 'Illegal Data Address' : 'x', message: 'm' } }) as ReadResult;
const answered = { ok: true, registers: [0] } as ReadResult;
async function probe(limit: number) {
	const plan = planProbe({ base: 256, fn: 3, type: 'INT32', size: 20 });
	const read = async (o: ReadOptions): Promise<ReadResult> => (o.address < 256 + limit ? answered : exc(2));
	return runProbe(plan, read, { host: 'h', timeoutMs: 100 });
}

describe('renderProbe', () => {
	it('boundary at 20 registers: registers consistent, elements contradicted', async () => {
		const h = renderProbe({ kind: 'result', side: 'output', result: await probe(20) });
		expect(h).toContain('evidence: device');
		expect(h).toContain('Not saved');
		expect(h).toMatch(/as registers[^]*consistent/);
		expect(h).toMatch(/as elements[^]*contradicted/);
		expect(h).toContain('Illegal Data Address');
		expect(h).toContain('400277');
		expect(h).toContain('answered');
	});
	it('boundary at 40 registers: elements consistent, registers contradicted', async () => {
		const h = renderProbe({ kind: 'result', side: 'output', result: await probe(40) });
		expect(h).toMatch(/as elements[^]*consistent/);
		expect(h).toMatch(/as registers[^]*contradicted/);
	});
	it('both inconclusive with a note when the device answers every address', async () => {
		const h = renderProbe({ kind: 'result', side: 'output', result: await probe(1000) });
		expect(h).toMatch(/as registers[^]*inconclusive/);
		expect(h).toMatch(/as elements[^]*inconclusive/);
		expect(h).toContain('may not enforce the image size');
	});
	it('inconclusive when the device is unreachable', async () => {
		const plan = planProbe({ base: 256, fn: 3, type: 'INT32', size: 20 });
		const read = async (): Promise<ReadResult> => ({ ok: false, error: { kind: 'connection', message: 'refused <x>', code: 'ECONNREFUSED' } }) as ReadResult;
		const h = renderProbe({ kind: 'result', side: 'input', result: await runProbe(plan, read, { host: 'h', timeoutMs: 100 }) });
		expect(h).toContain('inconclusive');
		expect(h).toContain('refused &lt;x&gt;');
		expect(h).toContain('could not connect');
	});
	it('says so when the two readings coincide', async () => {
		const plan = planProbe({ base: 0, fn: 3, type: 'INT16', size: 4 });
		const h = renderProbe({ kind: 'result', side: 'input', result: await runProbe(plan, async () => answered, { host: 'h', timeoutMs: 100 }) });
		expect(h).toContain('cannot tell');
	});
	it('renders errors escaped', () => {
		expect(renderProbe({ kind: 'error', message: 'bad <i>' })).toBe('<p class="err" role="alert">bad &lt;i&gt;</p>');
	});
});
