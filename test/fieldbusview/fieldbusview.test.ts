import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { parseRev } from '../../src/rev';
import { revFixture, v310Lines } from '../rev/fieldbusFixtures';
import { parseFieldbusMessage, POLL_MIN_MS } from '../../src/fieldbusview/messages';
import { buildFieldbusView } from '../../src/fieldbusview/model';
import { decodeLiveEntries, liveRange, resolveManualRange, renderLive } from '../../src/fieldbusview/live';
import { renderFieldbusHtml } from '../../src/fieldbusview/html';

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
const noCardRev = () => parseRev(Buffer.from(revFixture({ fb: [] }), 'latin1').toString('utf8'));
const opts = { nonce: 'abc', cspSource: 'vscode-webview:' };

describe('parseFieldbusMessage', () => {
	const live = { host: '10.0.0.5', port: 502, unitId: 1, timeoutMs: 2000 };
	it('accepts the known messages', () => {
		expect(parseFieldbusMessage({ type: 'save' })).toEqual({ type: 'save' });
		expect(parseFieldbusMessage({ type: 'setEditing', editing: true })).toEqual({ type: 'setEditing', editing: true });
		expect(parseFieldbusMessage({ type: 'selectSlot', slot: 3 })).toEqual({ type: 'selectSlot', slot: 3 });
		expect(parseFieldbusMessage({ type: 'open', file: 'a.iri', line: 4 })).toEqual({ type: 'open', file: 'a.iri', line: 4 });
		expect(parseFieldbusMessage({ type: 'apply', slot: 3, edits: [{ key: 'FB.BYTESWAP', value: 'WORD' }] })).toEqual({ type: 'apply', slot: 3, edits: [{ key: 'FB.BYTESWAP', value: 'WORD' }] });
		expect(parseFieldbusMessage({ type: 'readOnce', ...live })).toMatchObject({ type: 'readOnce', host: '10.0.0.5', swap: undefined });
		expect(parseFieldbusMessage({ type: 'poll', ...live, intervalMs: POLL_MIN_MS, swap: 'Word' })).toMatchObject({ type: 'poll', intervalMs: 250, swap: 'Word' });
		expect(parseFieldbusMessage({ type: 'stop' })).toEqual({ type: 'stop' });
		expect(parseFieldbusMessage({ type: 'readRange', ...live, fn: 4, addressMode: 'modicon', address: 300001, count: 10, valueType: 'int32' })).toMatchObject({ type: 'readRange', fn: 4, count: 10 });
	});
	it('rejects unknown and malformed messages, including any write', () => {
		const bads: unknown[] = [undefined, null, 'x', [], {}, { type: 'writeRegister', ...live }, { type: 'writeSingle' }, { type: 'save', extra: 1 },
			{ type: 'setEditing', editing: 'yes' }, { type: 'selectSlot', slot: 7 }, { type: 'selectSlot', slot: 1.5 }, { type: 'open', file: 1, line: 1 },
			{ type: 'apply', slot: 3, edits: [] }, { type: 'apply', slot: 3, edits: [{ key: 'FB.X', value: {} }] }, { type: 'apply', slot: 3, edits: 'x' }];
		for (const bad of bads) expect(parseFieldbusMessage(bad), JSON.stringify(bad)).toBeUndefined();
	});
	it('enforces the poll floor and the host/port/unit/timeout/count bounds', () => {
		expect(parseFieldbusMessage({ type: 'poll', ...live, intervalMs: POLL_MIN_MS - 1 })).toBeUndefined();
		expect(parseFieldbusMessage({ type: 'poll', ...live, intervalMs: 3_600_001 })).toBeUndefined();
		for (const bad of [{ port: 0 }, { port: 65536 }, { port: 1.5 }, { unitId: -1 }, { unitId: 256 }, { timeoutMs: 99 }, { timeoutMs: 60001 }, { host: '' }, { host: 'a b' }, { host: 'x'.repeat(256) }, { host: 5 }, { swap: 'Diag' }]) {
			expect(parseFieldbusMessage({ type: 'readOnce', ...live, ...bad }), JSON.stringify(bad)).toBeUndefined();
		}
		const range = { type: 'readRange', ...live, fn: 3, addressMode: 'zero', address: 0, count: 1, valueType: 'uint16' };
		expect(parseFieldbusMessage(range)).toBeDefined();
		for (const bad of [{ count: 0 }, { count: 126 }, { fn: 5 }, { fn: 6 }, { fn: 16 }, { address: -1 }, { address: 65536 }, { addressMode: 'x' }, { valueType: 'double' }]) {
			expect(parseFieldbusMessage({ ...range, ...bad }), JSON.stringify(bad)).toBeUndefined();
		}
	});
});

describe('buildFieldbusView', () => {
	it('composes card -> config -> map and the default host', () => {
		const v = buildFieldbusView(project(), rev({ 'FB.NETWORK.IPADDRESS': '192.168.1.50' }), 3);
		expect(v.cards.map(c => c.slot)).toEqual([3]);
		expect(v.selected?.slot).toBe(3);
		expect(v.defaultHost).toBe('192.168.1.50');
		expect(v.configSwap).toBe('Byte');
		const p = v.map.ports[0];
		expect(p.swap).toBe('Byte');
		expect(p.entries.map(e => e.registers)).toEqual([{ first: 400257, count: 2 }, { first: 400259, count: 2 }]);
		const swap = v.selected!.fields.find(f => f.key === 'FB.BYTESWAP')!;
		expect(swap).toMatchObject({ editable: true, kind: 'list', value: 'BYTE', enum: ['NONE', 'WORD', 'BYTE', 'BOTH'] });
		expect(v.selected!.fields.find(f => f.key === 'FB.PRODUCTNAME')!.editable).toBe(false);
	});
	it('default host ignores 0.0.0.0; no card gives no selection but still a map', () => {
		expect(buildFieldbusView(project(), rev(), 3).defaultHost).toBe('');
		const none = buildFieldbusView(project(), noCardRev());
		expect(none.cards).toEqual([]);
		expect(none.selected).toBeUndefined();
		expect(none.map.ports).toHaveLength(1);
		expect(buildFieldbusView(project(), undefined).selected).toBeUndefined();
	});
	it('falls back to the first card for an unknown slot', () => {
		expect(buildFieldbusView(project(), rev(), 5).selected?.slot).toBe(3);
	});
});

describe('live values', () => {
	const view = () => buildFieldbusView(project(), rev(), 3);
	it('range covers the toMaster entries (FC03, 0-based address)', () => {
		expect(liveRange(view().map)).toEqual({ fn: 3, address: 256, count: 4, modicon: 400257 });
		expect(liveRange({ ports: [], warnings: [] })).toBeUndefined();
	});
	it('decodes per entry with the card swap, and the override replaces it', () => {
		const map = view().map;
		const range = liveRange(map)!;
		// int32 1 and 2 with Byte swap: registers hold byte-swapped words
		const regs = [0x0000, 0x0100, 0x0000, 0x0200];
		const rows = decodeLiveEntries(map, range, regs, undefined);
		expect(rows.map(r => [r.name, r.raw, r.value])).toEqual([['a', [0, 256], 1], ['b', [0, 512], 2]]);
		const none = decodeLiveEntries(map, range, regs, 'None');
		expect(none[0].value).toBe(256);
		expect(none[0].swap).toBe('None');
		expect(rows[0].swap).toBe('Byte');
	});
	it('short responses do not throw', () => {
		const map = view().map;
		const rows = decodeLiveEntries(map, liveRange(map)!, [0, 1], undefined);
		expect(rows[1].error).toBeDefined();
	});
	it('manual range resolves Modicon and 0-based addresses and rejects a function mismatch', () => {
		expect(resolveManualRange({ fn: 3, addressMode: 'modicon', address: 400257, count: 4 })).toEqual({ fn: 3, address: 256, count: 4 });
		expect(resolveManualRange({ fn: 4, addressMode: 'zero', address: 10, count: 2 })).toEqual({ fn: 4, address: 10, count: 2 });
		expect('error' in resolveManualRange({ fn: 3, addressMode: 'modicon', address: 300001, count: 1 })).toBe(true);
		expect('error' in resolveManualRange({ fn: 3, addressMode: 'modicon', address: 12, count: 1 })).toBe(true);
	});
	it('renders errors inline and escapes', () => {
		const html = renderLive({ kind: 'error', message: 'Modbus exception 2: <Illegal Data Address>' });
		expect(html).toContain('Modbus exception 2: &lt;Illegal Data Address&gt;');
		const ok = renderLive({ kind: 'entries', startAddress: 256, registers: [0, 1, 0, 2], rows: decodeLiveEntries(view().map, liveRange(view().map)!, [0, 0x100, 0, 0x200], undefined), at: 'now' });
		expect(ok).toContain('<td>a</td>');
		expect(ok).toContain('400257');
	});
});

describe('renderFieldbusHtml', () => {
	const html = (v = buildFieldbusView(project(), rev({ 'FB.PRODUCTNAME': '<b>x</b>' }), 3)) => renderFieldbusHtml(v, opts);
	it('has the three sections, CSP and nonce', () => {
		const h = html();
		for (const id of ['id="card"', 'id="map"', 'id="live"']) expect(h).toContain(id);
		expect(h).toContain("default-src 'none'");
		expect(h).toContain("script-src 'nonce-abc'");
		expect(h).toContain('<td>a</td>');
		expect(h).toContain('data-file=');
		expect(h).toContain('a.iri');
		expect(h).not.toContain('<b>x</b>');
	});
	it('edit is off by default: toggle unchecked, editable inputs disabled', () => {
		const h = html();
		expect(h).toMatch(/id="editToggle"(?![^>]*checked)/);
		const inputs = [...h.matchAll(/<(?:input|select)[^>]*data-key="[^"]+"[^>]*>/g)].map(m => m[0]);
		expect(inputs.length).toBeGreaterThan(5);
		expect(inputs.every(i => i.includes('disabled'))).toBe(true);
		expect(h).toContain('unverified');
	});
	it('read-only keys have no input', () => {
		const h = html();
		expect(h).not.toMatch(/data-key="FB\.PRODUCTNAME"/);
		expect(h).toContain('FB.PRODUCTNAME');
	});
	it('no card: explains and offers no editing', () => {
		const h = renderFieldbusHtml(buildFieldbusView(project(), noCardRev()), opts);
		expect(h).toContain('no FB lines');
		expect(h).not.toContain('id="editToggle"');
		expect(h).not.toMatch(/data-key=/);
		expect(h).toContain('id="map"');
	});
	it('live section only reads: no write controls', () => {
		const h = html();
		const live = h.slice(h.indexOf('id="live"')).split('</section>')[0];
		expect(live).toContain('data-act="readOnce"');
		expect(live).toContain('data-act="poll"');
		expect(live).toContain('data-act="stop"');
		expect(live).toContain('data-act="readRange"');
		expect(live).toContain('value="502"');
		expect(live).not.toMatch(/data-act="(?!readOnce|poll|stop|readRange|probeSize)/);
		expect(h).not.toMatch(/writeRegister|writeSingle|FC0?5|FC0?6|FC1[56]/i);
	});
	it('prefills the host', () => {
		expect(html(buildFieldbusView(project(), rev({ 'FB.NETWORK.IPADDRESS': '192.168.1.50' }), 3))).toContain('value="192.168.1.50"');
	});
});
