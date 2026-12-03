/** Webview -> host message validation for the Fieldbus Suite panel. Pure. Only reads exist on the Modbus side. */
import type { DataType, SwapMode } from '../modbus/decode';
import { PROBE_TYPES } from '../modbus/probe';
import type { ProbeType } from '../modbus/probe';
import { parseSelectRevMessage } from '../revselect/revSelection';

export const POLL_MIN_MS = 250;
export const POLL_MAX_MS = 3_600_000;
export const MAX_READ_COUNT = 125;

export interface LiveParams {
	host: string;
	port: number;
	unitId: number;
	timeoutMs: number;
	/** Swap override for diagnosis; undefined = use the card swap. */
	swap: SwapMode | undefined;
}

export interface RangeParams {
	fn: 3 | 4;
	addressMode: 'modicon' | 'zero';
	address: number;
	count: number;
	valueType: DataType;
}

/** Read-only probe of the card size unit (issue #28 S5); swap does not apply. */
export interface ProbeParams {
	host: string;
	port: number;
	unitId: number;
	timeoutMs: number;
	side: 'input' | 'output';
	fn: 3 | 4;
	addressMode: 'modicon' | 'zero';
	/** Image base: Modicon (400001..) or 0-based protocol address. */
	base: number;
	valueType: ProbeType;
	/** The raw `FB.*.SIZE`. */
	size: number;
}

export type FieldbusMessage =
	| { type: 'open'; file: string; line: number }
	| { type: 'selectSlot'; slot: number }
	| { type: 'setEditing'; editing: boolean }
	| { type: 'apply'; slot: number; edits: { key: string; value: string }[] }
	| { type: 'save' }
	| { type: 'selectRev'; path: string }
	| { type: 'addCard'; slot: number }
	| { type: 'stop' }
	| ({ type: 'readOnce' } & LiveParams)
	| ({ type: 'poll'; intervalMs: number } & LiveParams)
	| ({ type: 'readRange' } & LiveParams & RangeParams)
	| ({ type: 'probeSize' } & ProbeParams);

const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const SWAPS: readonly string[] = ['None', 'Byte', 'Word', 'Both'];
const TYPES: readonly string[] = ['int16', 'uint16', 'int32', 'uint32', 'real32'];

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[]): boolean {
	return Object.keys(o).every(k => allowed.includes(k));
}

function liveParams(m: Record<string, unknown>): LiveParams | undefined {
	const host = m.host;
	if (typeof host !== 'string' || host.length < 1 || host.length > 255 || !/^[A-Za-z0-9._:-]+$/.test(host)) return;
	if (!int(m.port, 1, 65535) || !int(m.unitId, 0, 255) || !int(m.timeoutMs, 100, 60000)) return;
	if (m.swap !== undefined && !(typeof m.swap === 'string' && SWAPS.includes(m.swap))) return;
	return { host, port: m.port, unitId: m.unitId, timeoutMs: m.timeoutMs, swap: m.swap as SwapMode | undefined };
}

const LIVE_KEYS = ['host', 'port', 'unitId', 'timeoutMs', 'swap'];

/** Returns the typed message, or undefined for anything unknown or out of bounds. */
export function parseFieldbusMessage(raw: unknown): FieldbusMessage | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
	const m = raw as Record<string, unknown>;
	switch (m.type) {
		case 'selectRev': return parseSelectRevMessage(raw);
		case 'save': return onlyKeys(m, ['type']) ? { type: 'save' } : undefined;
		case 'addCard': return onlyKeys(m, ['type', 'slot']) && int(m.slot, 1, 6) ? { type: 'addCard', slot: m.slot } : undefined;
		case 'stop': return onlyKeys(m, ['type']) ? { type: 'stop' } : undefined;
		case 'setEditing': return onlyKeys(m, ['type', 'editing']) && typeof m.editing === 'boolean' ? { type: 'setEditing', editing: m.editing } : undefined;
		case 'selectSlot': return onlyKeys(m, ['type', 'slot']) && int(m.slot, 1, 6) ? { type: 'selectSlot', slot: m.slot } : undefined;
		case 'open':
			return onlyKeys(m, ['type', 'file', 'line']) && typeof m.file === 'string' && m.file.length > 0 && m.file.length <= 1024 && int(m.line, 0, 10_000_000)
				? { type: 'open', file: m.file, line: m.line } : undefined;
		case 'apply': {
			if (!onlyKeys(m, ['type', 'slot', 'edits']) || !int(m.slot, 1, 6) || !Array.isArray(m.edits) || m.edits.length < 1 || m.edits.length > 64) return;
			const edits: { key: string; value: string }[] = [];
			for (const e of m.edits) {
				if (!e || typeof e !== 'object' || Array.isArray(e)) return;
				const { key, value } = e as Record<string, unknown>;
				if (typeof key !== 'string' || !/^FB\.[A-Z0-9.]+$/.test(key) || typeof value !== 'string' || value.length > 255) return;
				edits.push({ key, value });
			}
			return { type: 'apply', slot: m.slot, edits };
		}
		case 'readOnce': {
			const p = onlyKeys(m, ['type', ...LIVE_KEYS]) ? liveParams(m) : undefined;
			return p && { type: 'readOnce', ...p };
		}
		case 'poll': {
			const p = onlyKeys(m, ['type', 'intervalMs', ...LIVE_KEYS]) ? liveParams(m) : undefined;
			if (!p || !int(m.intervalMs, POLL_MIN_MS, POLL_MAX_MS)) return;
			return { type: 'poll', intervalMs: m.intervalMs, ...p };
		}
		case 'probeSize': {
			const p = onlyKeys(m, ['type', 'side', 'fn', 'addressMode', 'base', 'valueType', 'size', 'host', 'port', 'unitId', 'timeoutMs']) ? liveParams(m) : undefined;
			if (!p || (m.side !== 'input' && m.side !== 'output') || (m.fn !== 3 && m.fn !== 4) || (m.addressMode !== 'modicon' && m.addressMode !== 'zero')) return;
			if (!int(m.base, 0, 999999) || (m.addressMode === 'zero' && m.base > 65535) || !int(m.size, 1, 65535)) return;
			if (typeof m.valueType !== 'string' || !(PROBE_TYPES as readonly string[]).includes(m.valueType)) return;
			return { type: 'probeSize', host: p.host, port: p.port, unitId: p.unitId, timeoutMs: p.timeoutMs, side: m.side, fn: m.fn, addressMode: m.addressMode, base: m.base, valueType: m.valueType as ProbeType, size: m.size };
		}
		case 'readRange': {
			const p = onlyKeys(m, ['type', 'fn', 'addressMode', 'address', 'count', 'valueType', ...LIVE_KEYS]) ? liveParams(m) : undefined;
			if (!p || (m.fn !== 3 && m.fn !== 4) || (m.addressMode !== 'modicon' && m.addressMode !== 'zero')) return;
			if (!int(m.address, 0, 999999) || (m.addressMode === 'zero' && m.address > 65535) || !int(m.count, 1, MAX_READ_COUNT)) return;
			if (typeof m.valueType !== 'string' || !TYPES.includes(m.valueType)) return;
			return { type: 'readRange', ...p, fn: m.fn, addressMode: m.addressMode, address: m.address, count: m.count, valueType: m.valueType as DataType };
		}
	}
	return undefined;
}
