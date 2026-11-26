/**
 * Fieldbus BusImage register-map inference (feature `odd/tasks/fieldbus-suite.md`, T3 / S2).
 *
 * Pure: works on the parsed project model (`src/irite`), no `vscode` import.
 *
 * What it reads
 * - calls `SetImage` / `SetImageReal` (1280 -> master, the master reads) and `GetImage` / `GetImageReal`
 *   (master -> 1280): `Api(port, image)`;
 * - accesses of the image array in the same routine: `image[idx] := expr` (Set) and any read of
 *   `image[idx]` (Get; the enclosing `x := ... image[idx]` names the entry);
 * - `constant integer` slot constants (name contains `Slot`, referenced by the routine), their trailing
 *   `-- 4xxxxx` comment (Modicon address) and `name = N` pairs in that comment (extra slot names);
 * - `type X is array[N] of ...` (`BusImage`) for the image size.
 *
 * Limits (see `FieldbusInference` docs): indexes that are variables or loop counters are reported as a warning
 * and never guessed; the image layout is the per-slot register count times the slot, so the address is derived,
 * not read from a device.
 */
import type { SwapMode } from '../modbus/decode';
import type { IriteConstant, IriteIndexAccess, IriteProjectModel, IriteRoutine } from '../irite';

export type FieldbusApi = 'SetImage' | 'SetImageReal' | 'GetImage' | 'GetImageReal';
export type FieldbusDirection = 'toMaster' | 'fromMaster';
export type FieldbusValueType = 'int32' | 'real32' | 'unknown';
export type FieldbusEvidence = 'code' | 'constant' | 'comment' | 'cardConfig' | 'assumption';

/**
 * Minimal fieldbus card configuration (the real `.rev` model arrives with T4). Every field is optional.
 * Units of the `*Size` fields are 16-bit registers (UNCONFIRMED: Revolution's own unit is not verified;
 * aura uses 20 for 10 int32 slots).
 */
export interface FieldbusCardConfig {
	/** Element type of the 1280 -> master image: 1 register for `int16`, 2 for `int32`/`real32`. */
	outputType?: 'int16' | 'int32' | 'real32';
	/** Size of the 1280 -> master image in 16-bit registers (UNCONFIRMED unit); only used for a bounds warning. */
	outputSize?: number;
	/** Element type of the master -> 1280 image. */
	inputType?: 'int16' | 'int32' | 'real32';
	/** Size of the master -> 1280 image in 16-bit registers (UNCONFIRMED unit); only used for a bounds warning. */
	inputSize?: number;
	/** Byte/word order of the card. Not applied to addresses; echoed on the port map for the decoder (T4/T5). */
	swap?: SwapMode;
	/** Modicon address of slot 1 of the OUTPUT (toMaster) image, e.g. 400257. Never applied to fromMaster. */
	registerBase?: number;
}

export interface FieldbusEntry {
	/** snake_case name from the slot constant (`SlotMapVersion` -> `map_version`), the assignment target (Get), or `slotN`. */
	name: string;
	/** 1-based BusImage index. */
	slot: number;
	valueType: FieldbusValueType;
	registers: {
		/** Modicon 4xxxxx address of the first register; undefined when no base is derivable. */
		first: number | undefined;
		count: number;
	};
	/** Set: the written expression(s), alternatives joined by ` | `. Get: the right-hand side that reads the slot. '' for entries known only from constants/comments. */
	sourceExpr: string;
	location: { file: string; line: number };
	comment?: string;
	evidence: FieldbusEvidence[];
}

export interface FieldbusPortMap {
	/** Literal or resolved constant; null when it could not be resolved (see `warnings`). */
	port: number | null;
	direction: FieldbusDirection;
	api: FieldbusApi;
	entries: FieldbusEntry[];
	/** Size of the `BusImage` array type when declared, otherwise the highest slot seen. */
	imageSize: number;
	/** Echo of `config.swap`, when given. */
	swap?: FieldbusCardConfig['swap'];
	warnings: string[];
}

export interface FieldbusInference {
	ports: FieldbusPortMap[];
	/** Project-wide warnings (none today). */
	warnings: string[];
}

const APIS: Record<string, FieldbusApi> = {
	setimage: 'SetImage', setimagereal: 'SetImageReal', getimage: 'GetImage', getimagereal: 'GetImageReal',
};
const DEFAULT_OUTPUT_BASE = 400257;
const SLOT_RE = /slot(?!s$)/i;
const ADDR_RE = /\b(4\d{5})\b/;

type Constants = Map<string, IriteConstant>;

/** Evaluates `N`, `CONST`, `A + B - 1` over integer constants; null when anything else is involved. */
export function evalInt(text: string, constants: Constants, depth = 0): number | null {
	if (depth > 8) {
		return null;
	}
	const re = /^\s*([+-]?)\s*([A-Za-z_]\w*|\d+)\s*/;
	let rest = text;
	let total = 0;
	let first = true;
	while (rest.trim() !== '') {
		const m = re.exec(rest);
		if (!m || (!first && m[1] === '')) {
			return null;
		}
		let v: number | null;
		if (/^\d+$/.test(m[2])) {
			v = Number(m[2]);
		} else {
			const c = constants.get(m[2].toLowerCase());
			v = c && /^integer$/i.test(c.type) ? evalInt(c.value, constants, depth + 1) : null;
		}
		if (v === null) {
			return null;
		}
		total += m[1] === '-' ? -v : v;
		rest = rest.slice(m[0].length);
		first = false;
	}
	return first ? null : total;
}

function snake(s: string): string {
	return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/^_+/, '').toLowerCase();
}

function slotName(constName: string): string {
	const i = constName.search(/slot/i);
	return snake(constName.slice(i + 4)) || snake(constName);
}

interface SlotConst { c: IriteConstant; slot: number }
interface Group {
	port: number | null;
	api: FieldbusApi;
	warnings: string[];
	slots: Map<number, Acc>;
	extraImageSize: number;
}
interface Acc {
	slot: number;
	name?: string;
	nameFromConst: boolean;
	exprs: string[];
	loc?: { file: string; line: number };
	comment?: string;
	commentAddr?: number;
	commentAddrLoc?: { file: string; line: number };
	evidence: Set<FieldbusEvidence>;
}

export function inferFieldbusMap(project: IriteProjectModel, config: FieldbusCardConfig = {}): FieldbusInference {
	const constants: Constants = new Map();
	for (const c of project.constants) {
		if (!constants.has(c.name.toLowerCase())) {
			constants.set(c.name.toLowerCase(), c);
		}
	}
	const arrayTypes = new Map((project.arrayTypes ?? []).map(a => [a.name.toLowerCase(), a]));
	const groups = new Map<string, Group>();

	for (const routine of project.routines) {
		collectRoutine(routine, constants, groups);
	}

	const ports: FieldbusPortMap[] = [];
	for (const g of groups.values()) {
		ports.push(finish(g, config, arrayTypes.get('busimage')?.bounds, constants));
	}
	return { ports, warnings: [] };
}

function collectRoutine(routine: IriteRoutine, constants: Constants, groups: Map<string, Group>): void {
	const calls = routine.calls
		.filter(c => APIS[c.callee.toLowerCase()] && c.args.length >= 2 && !c.parameterless)
		.map(c => ({ call: c, api: APIS[c.callee.toLowerCase()], array: c.args[1].trim() }));
	if (calls.length === 0) {
		return;
	}
	const accesses = routine.indexAccesses ?? [];
	const names = new Set((routine.idRefs ?? []).map(r => r.name.toLowerCase()));
	const slotConsts: SlotConst[] = [];
	for (const c of constants.values()) {
		if (!SLOT_RE.test(c.name) || !/^integer$/i.test(c.type) || !names.has(c.name.toLowerCase())) {
			continue;
		}
		const slot = evalInt(c.value, constants);
		if (slot !== null && slot >= 1) {
			slotConsts.push({ c, slot });
		}
	}
	const routineGroups = new Set<Group>();

	for (const { call, api, array } of calls) {
		const set = api.startsWith('Set');
		const portExpr = call.args[0].trim();
		const port = evalInt(portExpr, constants);
		const key = `${port === null ? `?${portExpr}` : port}|${api}`;
		let g = groups.get(key);
		if (!g) {
			g = { port, api, warnings: [], slots: new Map(), extraImageSize: 0 };
			groups.set(key, g);
			if (port === null) {
				g.warnings.push(`${routine.file}:${call.line}: port "${portExpr}" of ${call.callee} cannot be resolved to a literal or constant`);
			}
		}
		routineGroups.add(g);
		const sameKind = calls.filter(x => x.array.toLowerCase() === array.toLowerCase() && x.api.startsWith('Set') === set);
		for (const a of accesses) {
			if (a.array.toLowerCase() !== array.toLowerCase() || a.write !== set) {
				continue;
			}
			if (!owns(sameKind.map(x => x.call.line), call.line, a.line, set)) {
				continue;
			}
			addAccess(g, routine, a, constants);
		}
	}
	for (const g of routineGroups) {
		const onlyGroup = routineGroups.size === 1;
		for (const sc of slotConsts) {
			const inIndex = accesses.some(a => a.index.toLowerCase().includes(sc.c.name.toLowerCase()));
			if (!onlyGroup && !inIndex) {
				continue;
			}
			addConstant(g, sc);
		}
	}
}

/** Does the call at `callLine` own the access at `accessLine`? Writes: the first call at/after it; reads: the last call at/before it. */
function owns(callLines: number[], callLine: number, accessLine: number, set: boolean): boolean {
	const sorted = [...callLines].sort((a, b) => a - b);
	if (set) {
		return (sorted.find(l => l >= accessLine) ?? sorted[sorted.length - 1]) === callLine;
	}
	const before = sorted.filter(l => l <= accessLine);
	return (before.length ? before[before.length - 1] : sorted[0]) === callLine;
}

function acc(g: Group, slot: number): Acc {
	let a = g.slots.get(slot);
	if (!a) {
		a = { slot, nameFromConst: false, exprs: [], evidence: new Set() };
		g.slots.set(slot, a);
	}
	return a;
}

function addAccess(g: Group, routine: IriteRoutine, a: IriteIndexAccess, constants: Constants): void {
	const slot = evalInt(a.index, constants);
	if (slot === null || slot < 1) {
		g.warnings.push(`${routine.file}:${a.line}: index "${a.index}" of "${a.array}" is not a literal or constant; slot not inferred`);
		return;
	}
	const e = acc(g, slot);
	e.evidence.add('code');
	if (!/^\d+$/.test(a.index.trim())) {
		e.evidence.add('constant');
	}
	const expr = a.write ? a.value ?? '' : a.value ?? `${a.array}[${a.index}]`;
	if (expr && !e.exprs.includes(expr)) {
		e.exprs.push(expr);
	}
	if (!e.loc || a.line < e.loc.line) {
		e.loc = { file: routine.file, line: a.line };
	}
	if (!e.name && !a.write && a.target) {
		e.name = a.target.split('.').pop();
	}
}

function addConstant(g: Group, sc: SlotConst): void {
	const e = acc(g, sc.slot);
	e.evidence.add('constant');
	if (!e.nameFromConst) {
		e.name = slotName(sc.c.name);
		e.nameFromConst = true;
	}
	if (!e.loc) {
		e.loc = { file: sc.c.file, line: sc.c.line };
	}
	if (sc.c.comment) {
		e.comment = sc.c.comment;
		const addr = ADDR_RE.exec(sc.c.comment);
		if (addr) {
			e.commentAddr = Number(addr[1]);
			e.commentAddrLoc = { file: sc.c.file, line: sc.c.line };
			e.evidence.add('comment');
		}
		// "name = N" pairs name additional slots
		for (const m of sc.c.comment.matchAll(/([A-Za-z_]\w*)\s*=\s*(\d+)/g)) {
			const slot = Number(m[2]);
			if (slot >= 1 && slot !== sc.slot && !g.slots.has(slot)) {
				const x = acc(g, slot);
				x.name = m[1];
				x.nameFromConst = true;
				x.loc = { file: sc.c.file, line: sc.c.line };
				x.evidence.add('comment');
			}
		}
	}
}

function finish(g: Group, config: FieldbusCardConfig, bounds: string | undefined, constants: Constants): FieldbusPortMap {
	const toMaster = g.api.startsWith('Set');
	const real = g.api.endsWith('Real');
	const warnings = [...g.warnings];
	const cfgType = toMaster ? config.outputType : config.inputType;
	const cfgSize = toMaster ? config.outputSize : config.inputSize;
	const count = cfgType ? (cfgType === 'int16' ? 1 : 2) : 2;
	if (cfgType && ((cfgType === 'real32') !== real)) {
		warnings.push(`${g.api} implies ${real ? 'real32' : 'int32'} but the card config ${toMaster ? 'output' : 'input'} type is ${cfgType}`);
	}
	const accs = [...g.slots.values()].sort((a, b) => a.slot - b.slot);

	// Base address: card config (output only) > comment-derived > assumed 400257 (output only).
	const commented = accs.filter(a => a.commentAddr !== undefined);
	let base: number | undefined;
	let baseSource: FieldbusEvidence | undefined;
	if (toMaster && config.registerBase !== undefined) {
		base = config.registerBase;
		baseSource = 'cardConfig';
	} else if (commented.length) {
		base = commented[0].commentAddr! - count * (commented[0].slot - 1);
		baseSource = 'comment';
	} else if (toMaster) {
		base = DEFAULT_OUTPUT_BASE;
		baseSource = 'assumption';
	}
	const addr = (slot: number): number | undefined => (base === undefined ? undefined : base + count * (slot - 1));
	let agree = true;
	for (const a of commented) {
		const want = addr(a.slot)!;
		if (a.commentAddr !== want) {
			agree = false;
			const l = a.commentAddrLoc!;
			warnings.push(`${l.file}:${l.line}: comment says ${a.commentAddr} for slot ${a.slot} but the computed register is ${want}`);
		}
	}
	const strideConfirmed = baseSource === 'comment' && commented.length >= 2 && agree;
	const strideAssumed = !cfgType && !strideConfirmed;
	if (cfgSize !== undefined) {
		const over = accs.filter(a => a.slot * count > cfgSize);
		if (over.length) {
			warnings.push(`slot ${over[over.length - 1].slot} ends at register ${over[over.length - 1].slot * count}, beyond ${toMaster ? 'outputSize' : 'inputSize'} ${cfgSize}`);
		}
	}

	let imageSize = accs.reduce((m, a) => Math.max(m, a.slot), 0);
	if (bounds !== undefined) {
		const n = evalInt(bounds, constants);
		const range = /^(.*?)\.\.(.*)$/.exec(bounds);
		const hi = range ? evalInt(range[2], constants) : n;
		if (hi !== null) {
			imageSize = hi;
		}
	}
	// int16 has no FieldbusValueType: reported as unknown until the decoder knows better.
	const valueType: FieldbusValueType = cfgType ? (cfgType === 'real32' ? 'real32' : cfgType === 'int32' ? 'int32' : 'unknown') : real ? 'real32' : 'int32';
	const order: FieldbusEvidence[] = ['code', 'constant', 'comment', 'cardConfig', 'assumption'];
	const entries: FieldbusEntry[] = accs.map(a => {
		const ev = new Set(a.evidence);
		if (baseSource) {
			ev.add(baseSource);
		}
		if (cfgType) {
			ev.add('cardConfig');
		}
		if (strideAssumed) {
			ev.add('assumption');
		}
		const entry: FieldbusEntry = {
			name: a.name ?? `slot${a.slot}`,
			slot: a.slot,
			valueType,
			registers: { first: addr(a.slot), count },
			sourceExpr: a.exprs.join(' | '),
			location: a.loc ?? { file: '', line: 0 },
			evidence: order.filter(k => ev.has(k)),
		};
		if (a.comment) {
			entry.comment = a.comment;
		}
		return entry;
	});
	const out: FieldbusPortMap = {
		port: g.port, direction: toMaster ? 'toMaster' : 'fromMaster', api: g.api, entries, imageSize, warnings,
	};
	if (config.swap) {
		out.swap = config.swap;
	}
	return out;
}
