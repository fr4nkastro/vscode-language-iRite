/** Live Modbus (read only) helpers: ranges, per-entry decoding with swap, HTML fragment of a result. Pure. */
import type { FieldbusInference, FieldbusValueType } from '../fieldbus';
import { decodeAll, decodeValue, fromModicon } from '../modbus/decode';
import type { DataType, SwapMode } from '../modbus/decode';
import { MAX_READ_COUNT } from './messages';

export const esc = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface LiveRange {
	fn: 3 | 4;
	/** 0-based protocol address of the first register. */
	address: number;
	count: number;
	/** Modicon address of the first register. */
	modicon: number;
}

/** The FC03 range covering every toMaster entry with a known address; undefined when there is none. */
export function liveRange(map: FieldbusInference): LiveRange | undefined {
	let lo = Infinity;
	let hi = -Infinity;
	for (const p of map.ports) {
		if (p.direction !== 'toMaster') continue;
		for (const e of p.entries) {
			if (e.registers.first === undefined) continue;
			lo = Math.min(lo, e.registers.first);
			hi = Math.max(hi, e.registers.first + e.registers.count - 1);
		}
	}
	if (!Number.isFinite(lo)) return undefined;
	try {
		const start = fromModicon(lo);
		return { fn: 3, address: start.address, count: Math.min(hi - lo + 1, MAX_READ_COUNT), modicon: lo };
	} catch {
		return undefined;
	}
}

export interface LiveRow {
	port: number | null;
	name: string;
	slot: number;
	modicon: number;
	count: number;
	valueType: FieldbusValueType;
	raw: number[];
	value?: number;
	swap: SwapMode;
	error?: string;
}

function decodeType(t: FieldbusValueType, count: number): DataType {
	if (t === 'real32') return 'real32';
	if (t === 'int32') return 'int32';
	return count === 1 ? 'int16' : 'int32';
}

/** Decodes every toMaster entry from `registers` (which start at `range.address`). The override replaces the card swap. */
export function decodeLiveEntries(map: FieldbusInference, range: LiveRange, registers: number[], override: SwapMode | undefined): LiveRow[] {
	const rows: LiveRow[] = [];
	for (const p of map.ports) {
		if (p.direction !== 'toMaster') continue;
		const swap = override ?? p.swap ?? 'None';
		for (const e of p.entries) {
			if (e.registers.first === undefined) continue;
			const row: LiveRow = { port: p.port, name: e.name, slot: e.slot, modicon: e.registers.first, count: e.registers.count, valueType: e.valueType, raw: [], swap };
			const index = e.registers.first - range.modicon;
			if (index < 0 || index + e.registers.count > registers.length) {
				row.error = `registers ${index}..${index + e.registers.count - 1} are outside the ${registers.length} read`;
			} else {
				row.raw = registers.slice(index, index + e.registers.count);
				try { row.value = decodeValue(registers, index, decodeType(e.valueType, e.registers.count), swap); } catch (err) { row.error = (err as Error).message; }
			}
			rows.push(row);
		}
	}
	return rows;
}

export function resolveManualRange(p: { fn: 3 | 4; addressMode: 'modicon' | 'zero'; address: number; count: number }): { fn: 3 | 4; address: number; count: number } | { error: string } {
	if (p.addressMode === 'zero') return { fn: p.fn, address: p.address, count: p.count };
	try {
		const m = fromModicon(p.address);
		if (m.fn !== p.fn) return { error: `Modicon ${p.address} is a ${m.kind} register (function ${m.fn}), but function ${p.fn} was selected` };
		return { fn: p.fn, address: m.address, count: p.count };
	} catch (e) {
		return { error: (e as Error).message };
	}
}

export type LiveState =
	| { kind: 'error'; message: string }
	| { kind: 'entries'; startAddress: number; registers: number[]; rows: LiveRow[]; at: string }
	| { kind: 'range'; startAddress: number; registers: number[]; valueType: DataType; swap: SwapMode; at: string };

const hex = (r: number) => `0x${r.toString(16).toUpperCase().padStart(4, '0')}`;
const num = (v: number | undefined) => (v === undefined ? '' : Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(9))));

function rawTable(start: number, regs: number[]): string {
	return `<table><thead><tr><th>Address (0-based)</th><th>dec</th><th>hex</th></tr></thead><tbody>${regs.map((r, i) => `<tr><td>${start + i}</td><td>${r}</td><td>${hex(r)}</td></tr>`).join('')}</tbody></table>`;
}

/** HTML fragment inserted into the live result container (everything escaped). */
export function renderLive(s: LiveState): string {
	if (s.kind === 'error') return `<p class="err" role="alert">${esc(s.message)}</p>`;
	if (s.kind === 'entries') {
		const body = s.rows.map(r => `<tr><td>${esc(r.port ?? '?')}</td><td>${esc(r.name)}</td><td>${r.modicon}${r.count > 1 ? `-${r.modicon + r.count - 1}` : ''}</td><td>${esc(r.valueType)}</td><td>${esc(r.swap)}</td><td>${r.raw.map(hex).join(' ')}</td><td>${r.error ? `<span class="err">${esc(r.error)}</span>` : esc(num(r.value))}</td></tr>`).join('');
		return `<p class="muted">Read at ${esc(s.at)} (${s.registers.length} registers from address ${s.startAddress}).</p><table><thead><tr><th>Port</th><th>Entry</th><th>Register</th><th>Type</th><th>Swap</th><th>Raw</th><th>Value</th></tr></thead><tbody>${body}</tbody></table><details><summary>Raw registers</summary>${rawTable(s.startAddress, s.registers)}</details>`;
	}
	const values = decodeAll(s.registers, s.valueType, s.swap);
	return `<p class="muted">Read at ${esc(s.at)} (${s.registers.length} registers from address ${s.startAddress}; decoded as ${esc(s.valueType)}, swap ${esc(s.swap)}).</p>${rawTable(s.startAddress, s.registers)}<p>Decoded: ${values.map(v => esc(num(v))).join(', ')}</p>`;
}
