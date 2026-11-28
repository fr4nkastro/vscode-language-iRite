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
 * Indexes (issue #28)
 * - init loop `for i := a to b loop arr[i] := <constant>; end loop;` creates no entries and no warning; it is
 *   recorded as `FieldbusPortMap.init` (and `b` is the `imageSize` evidence when no array bound is declared);
 * - a computed index (a variable, or constants +/- variables) is evaluated per value when every variable has a
 *   finite known range (at most `MAX_VALUES` values): enclosing `for` bounds; else the last `v := <expr>` before
 *   the use; else a parameter's call-site literals/constants (all call sites in the project); else the enclosing
 *   `if/elsif` guards (`v = C`, `v >= a and v <= b`). One entry per slot, evidence `code`.
 *   Limits: only the last assignment before the use is considered (branches are not followed); only `+`/`-`
 *   are evaluated; an unbounded index is reported as a warning and never guessed.
 * The image layout is the per-slot register count times the slot, so the address is derived, not read from a device.
 */
import type { SwapMode } from '../modbus/decode';
import type { IriteConstant, IriteForLoop, IriteIndexAccess, IriteProjectModel, IriteRoutine } from '../irite';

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

/** A classified message about the inferred map. `warning` = something may be wrong; `info` = how to read the result. */
export interface FieldbusMessage {
	severity: 'info' | 'warning';
	/** Stable identifier, e.g. `index-unresolved`. */
	code: string;
	/** States the consequence, not only the cause. */
	text: string;
	location?: { file: string; line: number };
}

/** A zero-fill / init loop over the image: `for i := from to to loop arr[i] := <constant>; end loop;`. */
export interface FieldbusInit {
	from: number;
	to: number;
	/** Line of the assignment inside the loop. */
	location: { file: string; line: number };
}

export interface FieldbusPortMap {
	/** Literal or resolved constant; null when it could not be resolved (see `warnings`). */
	port: number | null;
	direction: FieldbusDirection;
	api: FieldbusApi;
	entries: FieldbusEntry[];
	/** Size of the `BusImage` array type when declared, otherwise the init loop's upper bound or the highest slot seen. */
	imageSize: number;
	/** First init loop found on this image (later ones are ignored). Absent when none. */
	init?: FieldbusInit;
	/** Echo of `config.swap`, when given. */
	swap?: FieldbusCardConfig['swap'];
	/** Texts of the `messages` with severity `warning` (kept for consumers that predate `messages`). */
	warnings: string[];
	/** Every message about this port, in the order found. */
	messages: FieldbusMessage[];
}

export interface FieldbusInference {
	ports: FieldbusPortMap[];
	/** Project-wide warnings (none today). */
	warnings: string[];
	/** Every port's messages concatenated in port order plus project-wide ones (a union, not additional messages). Always set by `inferFieldbusMap`; optional only so hand-built values of older shape still type-check. */
	messages?: FieldbusMessage[];
}

const APIS: Record<string, FieldbusApi> = {
	setimage: 'SetImage', setimagereal: 'SetImageReal', getimage: 'GetImage', getimagereal: 'GetImageReal',
};
const DEFAULT_OUTPUT_BASE = 400257;
const SLOT_RE = /slot(?!s$)/i;
const ADDR_RE = /\b(4\d{5})\b/;
/** Largest number of values a computed index may take before it counts as unbounded. */
const MAX_VALUES = 64;

type Constants = Map<string, IriteConstant>;

/** Evaluates `N`, `CONST`, `A + B - 1` over integer constants; null when anything else is involved. */
export function evalInt(text: string, constants: Constants, depth = 0, vars?: Map<string, number>): number | null {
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
		} else if (vars?.has(m[2].toLowerCase())) {
			v = vars.get(m[2].toLowerCase())!;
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
	msgs: FieldbusMessage[];
	slots: Map<number, Acc>;
	init?: FieldbusInit;
	/** Slot sets resolved from computed indexes (for the comment cross-check). */
	computed: { slots: number[] }[];
	checked: Set<string>;
}
interface Ctx { project: IriteProjectModel; constants: Constants }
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
	computed?: boolean;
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
	const ctx: Ctx = { project, constants };

	for (const routine of project.routines) {
		collectRoutine(routine, ctx, groups);
	}

	const ports: FieldbusPortMap[] = [];
	for (const g of groups.values()) {
		ports.push(finish(g, config, arrayTypes.get('busimage')?.bounds, constants));
	}
	return { ports, warnings: [], messages: ports.flatMap(p => p.messages) };
}

function collectRoutine(routine: IriteRoutine, ctx: Ctx, groups: Map<string, Group>): void {
	const { constants } = ctx;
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
			g = { port, api, msgs: [], slots: new Map(), computed: [], checked: new Set() };
			groups.set(key, g);
			if (port === null) {
				g.msgs.push({
					severity: 'warning', code: 'port-unresolved',
					text: `${routine.file}:${call.line}: port "${portExpr}" of ${call.callee} cannot be resolved to a literal or constant; its entries are listed under that expression with no port number`,
					location: { file: routine.file, line: call.line },
				});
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
			addAccess(g, routine, a, ctx);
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
			checkCommentSlots(g, sc);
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

function fmtSlots(slots: number[]): string {
	const s = [...new Set(slots)].sort((a, b) => a - b);
	const out: string[] = [];
	for (let i = 0; i < s.length; ) {
		let j = i;
		while (j + 1 < s.length && s[j + 1] === s[j] + 1) {
			j++;
		}
		out.push(j > i ? `${s[i]}..${s[j]}` : `${s[i]}`);
		i = j + 1;
	}
	return out.join(', ');
}

/** Innermost `for` loop of `routine` over variable `name` that covers `line`. */
function loopOf(routine: IriteRoutine, name: string, line: number): IriteForLoop | undefined {
	const covering = (routine.forLoops ?? []).filter(l => l.var.toLowerCase() === name.toLowerCase() && l.line <= line && (l.endLine === undefined || line <= l.endLine));
	return covering[covering.length - 1];
}

const NUMBER_RE = /^[+-]?\d+(\.\d+)?$/;

function addAccess(g: Group, routine: IriteRoutine, a: IriteIndexAccess, ctx: Ctx): void {
	const { constants } = ctx;
	const literal = evalInt(a.index, constants);
	if (literal !== null && literal >= 1) {
		addSlotAccess(g, routine, a, literal, !/^\d+$/.test(a.index.trim()), false);
		return;
	}
	if (literal === null) {
		// S1: `for i := a to b loop arr[i] := <constant>; end loop;`
		const v = a.index.trim();
		const loop = a.write && /^[A-Za-z_]\w*$/.test(v) ? loopOf(routine, v, a.line) : undefined;
		const val = (a.value ?? '').trim();
		if (loop && (NUMBER_RE.test(val) || evalInt(val, constants) !== null)) {
			const from = evalInt(loop.from, constants);
			const to = evalInt(loop.to, constants);
			if (from !== null && to !== null && !loop.by) {
				const loc = { file: routine.file, line: a.line };
				g.init ??= { from, to, location: loc };
				g.msgs.push({
					severity: 'info', code: 'init-loop',
					text: `${routine.file}:${a.line}: slots ${from}..${to} are initialized by a loop (${a.array}[${v}] := ${val}); the loop adds no entries and does not affect the rest of the map`,
					location: loc,
				});
				return;
			}
		}
	}
	const values = literal === null ? valuesOfExpr(ctx, routine, a.index, a.line, 0, a.conditions) : null;
	const slots = (values ?? []).filter(x => x >= 1);
	if (slots.length === 0) {
		g.msgs.push({
			severity: 'warning', code: 'index-unresolved',
			text: `${routine.file}:${a.line}: index "${a.index}" is computed at run time; its slots could not be derived statically (the rest of the map is unaffected)`,
			location: { file: routine.file, line: a.line },
		});
		return;
	}
	for (const slot of slots) {
		addSlotAccess(g, routine, a, slot, false, true);
	}
	g.computed.push({ slots });
	g.msgs.push({
		severity: 'info', code: 'index-resolved',
		text: `${routine.file}:${a.line}: index "${a.index}" was evaluated for each value of its variables and resolved to slot${slots.length > 1 ? 's' : ''} ${fmtSlots(slots)}`,
		location: { file: routine.file, line: a.line },
	});
}

// ---- bounded evaluation of computed indexes (S2) ----

/** Values of the integer expression `expr` (constants, `+`/`-`, variables with a known finite range) at `line`; null when unbounded. */
function valuesOfExpr(ctx: Ctx, routine: IriteRoutine, expr: string, line: number, depth: number, conds?: string[]): number[] | null {
	if (depth > 6 || !/^[\s\w+-]*$/.test(expr)) {
		return null;
	}
	const ids = [...new Set((expr.match(/[A-Za-z_]\w*/g) ?? []).map(x => x.toLowerCase()).filter(x => !ctx.constants.has(x)))];
	if (ids.length === 0) {
		const v = evalInt(expr, ctx.constants);
		return v === null ? null : [v];
	}
	const sets: number[][] = [];
	let combos = 1;
	for (const id of ids) {
		const vs = valuesOfVar(ctx, routine, id, line, depth, conds);
		if (vs === null) {
			return null;
		}
		combos *= Math.max(vs.length, 1);
		if (combos > MAX_VALUES) {
			return null;
		}
		sets.push(vs);
	}
	const out = new Set<number>();
	const vars = new Map<string, number>();
	const walk = (k: number): boolean => {
		if (k === ids.length) {
			const v = evalInt(expr, ctx.constants, 0, vars);
			if (v === null) {
				return false;
			}
			out.add(v);
			return true;
		}
		for (const x of sets[k]) {
			vars.set(ids[k], x);
			if (!walk(k + 1)) {
				return false;
			}
		}
		return true;
	};
	if (!walk(0)) {
		return null;
	}
	return [...out].sort((a, b) => a - b);
}

function range(lo: number, hi: number, step = 1): number[] | null {
	if (!(step > 0)) {
		return null;
	}
	const n = Math.floor((hi - lo) / step) + 1;
	if (n > MAX_VALUES) {
		return null;
	}
	return Array.from({ length: Math.max(n, 0) }, (_, i) => lo + i * step);
}

function valuesOfVar(ctx: Ctx, routine: IriteRoutine, name: string, line: number, depth: number, conds?: string[]): number[] | null {
	const loop = loopOf(routine, name, line);
	if (loop) {
		const lo = evalInt(loop.from, ctx.constants);
		const hi = evalInt(loop.to, ctx.constants);
		const step = loop.by === undefined ? 1 : evalInt(loop.by, ctx.constants);
		return lo === null || hi === null || step === null ? null : range(lo, hi, step);
	}
	const assigns = (routine.localAssigns ?? []).filter(x => x.target.toLowerCase() === name && x.line < line);
	if (assigns.length > 0) {
		const last = assigns[assigns.length - 1];
		const v = valuesOfExpr(ctx, routine, last.value, last.line, depth + 1);
		if (v !== null) {
			return v;
		}
	}
	const idx = routine.params.findIndex(p => p.name.toLowerCase() === name);
	if (idx >= 0) {
		const all = new Set<number>();
		let sites = 0;
		let ok = true;
		for (const r of ctx.project.routines) {
			for (const c of r.calls) {
				if (c.parameterless || c.callee.toLowerCase() !== routine.name.toLowerCase() || c.args.length <= idx) {
					continue;
				}
				sites++;
				const v = valuesOfExpr(ctx, r, c.args[idx], c.line, depth + 1);
				if (v === null) {
					ok = false;
				} else {
					v.forEach(x => all.add(x));
				}
			}
		}
		if (ok && sites > 0 && all.size <= MAX_VALUES) {
			return [...all].sort((a, b) => a - b);
		}
	}
	return conds ? guardValues(conds, name, ctx.constants) : null;
}

/** Values of `name` allowed by the enclosing conditions (all that bound it are intersected); null when none bounds it. */
function guardValues(conds: string[], name: string, constants: Constants): number[] | null {
	let result: number[] | null = null;
	for (const cond of conds) {
		const vs = condValues(cond, name, constants);
		if (vs !== null) {
			result = result === null ? vs : result.filter(x => vs.includes(x));
		}
	}
	return result;
}

function condValues(cond: string, name: string, constants: Constants): number[] | null {
	if (/\bnot\b/i.test(cond)) {
		return null;
	}
	const union = new Set<number>();
	for (const alt of cond.split(/\s+or\s+/i)) {
		let lo = -Infinity;
		let hi = Infinity;
		for (const raw of alt.split(/\s+and\s+/i)) {
			const atom = raw.trim().replace(/^\(+\s*/, '').replace(/\s*\)+$/, '');
			const m = /^(.+?)\s*(>=|<=|=|>|<)\s*(.+)$/.exec(atom);
			if (!m || atom.includes('<>')) {
				continue;
			}
			const left = m[1].trim().toLowerCase();
			const right = m[3].trim().toLowerCase();
			let op = m[2];
			let c: number | null;
			if (left === name) {
				c = evalInt(right, constants);
			} else if (right === name) {
				c = evalInt(left, constants);
				op = { '>=': '<=', '<=': '>=', '>': '<', '<': '>', '=': '=' }[op]!;
			} else {
				continue;
			}
			if (c === null) {
				continue;
			}
			if (op === '=' || op === '>=' || op === '>') {
				lo = Math.max(lo, op === '>' ? c + 1 : c);
			}
			if (op === '=' || op === '<=' || op === '<') {
				hi = Math.min(hi, op === '<' ? c - 1 : c);
			}
		}
		const r = Number.isFinite(lo) && Number.isFinite(hi) ? range(lo, hi) : null;
		if (r === null) {
			return null;
		}
		r.forEach(x => union.add(x));
	}
	return union.size ? [...union].sort((a, b) => a - b) : null;
}

/** Warns when the slot constant's comment lists other slots than the ones the code resolved around that constant. */
function checkCommentSlots(g: Group, sc: SlotConst): void {
	const comment = sc.c.comment;
	if (!comment) {
		return;
	}
	const claimed = [sc.slot, ...[...comment.matchAll(/([A-Za-z_]\w*)\s*=\s*(\d+)/g)].map(m => Number(m[2]))];
	if (claimed.length < 2) {
		return;
	}
	for (const r of g.computed) {
		const key = `${sc.c.name}|${r.slots.join(',')}`;
		if (!r.slots.includes(sc.slot) || g.checked.has(key)) {
			continue;
		}
		g.checked.add(key);
		const same = r.slots.length === new Set(claimed).size && claimed.every(x => r.slots.includes(x));
		if (!same) {
			g.msgs.push({
				severity: 'warning', code: 'comment-slots-mismatch',
				text: `${sc.c.file}:${sc.c.line}: comment of ${sc.c.name} lists slots ${fmtSlots(claimed)} but the code resolves slots ${fmtSlots(r.slots)}; the entries follow the code, the comment names apply only where they agree`,
				location: { file: sc.c.file, line: sc.c.line },
			});
		}
	}
}

function addSlotAccess(g: Group, routine: IriteRoutine, a: IriteIndexAccess, slot: number, usesConstant: boolean, computed: boolean): void {
	const e = acc(g, slot);
	e.evidence.add('code');
	if (usesConstant) {
		e.evidence.add('constant');
	}
	if (computed) {
		e.computed = true;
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
			const existing = g.slots.get(slot);
			if (slot >= 1 && slot !== sc.slot && (!existing || (existing.computed && !existing.nameFromConst))) {
				const x = acc(g, slot);
				x.name = m[1];
				x.nameFromConst = true;
				x.loc ??= { file: sc.c.file, line: sc.c.line };
				x.evidence.add('comment');
			}
		}
	}
}

function finish(g: Group, config: FieldbusCardConfig, bounds: string | undefined, constants: Constants): FieldbusPortMap {
	const toMaster = g.api.startsWith('Set');
	const real = g.api.endsWith('Real');
	const msgs = [...g.msgs];
	const warn = (code: string, text: string, location?: { file: string; line: number }): void => {
		msgs.push(location ? { severity: 'warning', code, text, location } : { severity: 'warning', code, text });
	};
	const cfgType = toMaster ? config.outputType : config.inputType;
	const cfgSize = toMaster ? config.outputSize : config.inputSize;
	const count = cfgType ? (cfgType === 'int16' ? 1 : 2) : 2;
	if (cfgType && ((cfgType === 'real32') !== real)) {
		warn('card-type-mismatch', `${g.api} implies ${real ? 'real32' : 'int32'} but the card config ${toMaster ? 'output' : 'input'} type is ${cfgType}; the registers per slot follow the card config type`);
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
			warn('comment-address-mismatch', `${l.file}:${l.line}: comment says ${a.commentAddr} for slot ${a.slot} but the computed register is ${want}; the computed register is the one reported`, l);
		}
	}
	const strideConfirmed = baseSource === 'comment' && commented.length >= 2 && agree;
	const strideAssumed = !cfgType && !strideConfirmed;
	if (cfgSize !== undefined) {
		const over = accs.filter(a => a.slot * count > cfgSize);
		if (over.length) {
			warn('size-exceeded', `slot ${over[over.length - 1].slot} ends at register ${over[over.length - 1].slot * count}, beyond ${toMaster ? 'outputSize' : 'inputSize'} ${cfgSize}; the entries are still listed`);
		}
	}

	let imageSize = accs.reduce((m, a) => Math.max(m, a.slot), 0);
	let declared = false;
	if (bounds !== undefined) {
		const n = evalInt(bounds, constants);
		const rng = /^(.*?)\.\.(.*)$/.exec(bounds);
		const hi = rng ? evalInt(rng[2], constants) : n;
		if (hi !== null) {
			imageSize = hi;
			declared = true;
		}
	}
	if (!declared && g.init) {
		imageSize = Math.max(imageSize, g.init.to);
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
		port: g.port, direction: toMaster ? 'toMaster' : 'fromMaster', api: g.api, entries, imageSize,
		warnings: msgs.filter(m => m.severity === 'warning').map(m => m.text), messages: msgs,
	};
	if (g.init) {
		out.init = g.init;
	}
	if (config.swap) {
		out.swap = config.swap;
	}
	return out;
}
