/**
 * `fieldbus map` and `modbus read` of the headless CLI (pure: no `vscode` import; file IO and the Modbus reader are
 * injected). Both are READ-ONLY: `modbus` has no write subcommand (user decision L2 of
 * `odd/tasks/fieldbus-suite.md`: only FC03/FC04) and `modbus write` is refused as a usage error. `fieldbus map`,
 * `fieldbus card` and `modbus read` are read-only; `fieldbus set` and `fieldbus add-card` are the writers (dry-run by default,
 * shared protocol of `./writeCore`, plans and validation of `src/rev/fieldbusSave.ts` and `fieldbusAdd.ts`).
 *   fieldbus card <file.rev> [--slot n]                         (read-only: every card of the .rev as JSON)
 *   fieldbus set  <file.rev> --slot n KEY=VALUE... [--write] [--expect-hash h] [--dry-run]   (WRITE, dry-run by default)
 *   fieldbus add-card <file.rev> --slot n [--write] [--expect-hash h] [--dry-run]   (WRITE, dry-run by default; slot with HARDWARE code 0 only)
 *   fieldbus map  <projectDir|main.src> [--rev file.rev [--slot n]] [--swap S] [--register-base n] [--output-type t] [--output-size n] [--input-type t] [--input-size n]
 *   modbus read   --host ip [--port 502] [--unit 1] [--fn 3|4] --address n --count n [--timeout-ms 2000] [--type t] [--swap S]
 *   modbus probe-size --host ip [--port 502] [--unit 1] [--fn 3|4] --base n (--type t --size n | --rev file.rev --slot n --side input|output) [--timeout-ms 2000]
 *     (read-only FC03/FC04 probe of the unit of FB.INPUT/OUTPUT.SIZE, evidence "device", never persisted; exit 0 when it ran, 1 when every read failed to connect, 2 usage)
 *   modbus read   --host ip --map <projectDir|main.src> [--rev file.rev [--slot n]] [...]   (range of the inferred toMaster entries, decoded by name)
 * Success is JSON on stdout (exit 0); errors are JSON `{ ok:false, command, error }`: 1 not readable / device
 * unreachable or answering with an error, 2 usage.
 */
import * as path from "node:path";
import { compareSizeWithMap, inferFieldbusMap } from "../fieldbus";
import { fieldbusCardConfig } from "../fieldbus/cardConfig";
import type { FieldbusCardConfig, FieldbusEntry, FieldbusInference, FieldbusMessage, FieldbusSizeInterpretation } from "../fieldbus";
import { loadIriteProject } from "../irite";
import { readRegisters } from "../modbus/client";
import type { ModbusError, ReadOptions, ReadResult } from "../modbus/client";
import { MAX_QUANTITY } from "../modbus/frame";
import { PROBE_TYPES, ProbeError, planProbe, registersPerElement, runProbe } from "../modbus/probe";
import type { ProbeType } from "../modbus/probe";
import { parseRev } from "../rev";
import { readConfigHash } from "../rev/configHash";
import { fieldbusRaw, fieldbusSettings, fieldbusSpecs, readFieldbusCards } from "../rev/fieldbus";
import type { FieldbusCard, FieldbusEdit } from "../rev/fieldbus";
import { planAddFieldbusCard } from "../rev/fieldbusAdd";
import { FieldbusSaveError, planFieldbusSave } from "../rev/fieldbusSave";
import { decodeAll, decodeValue, fromModicon, toModicon } from "../modbus/decode";
import type { DataType, SwapMode } from "../modbus/decode";
import type { CliIo, CliResult } from "./revCli";
import { EXIT, Refusal, runWriteCommand, sha256, usageFailure } from "./writeCore";

/** The injected Modbus reader (the real one is `readRegisters`; tests pass a fake or a local server). */
export type ModbusReader = (o: ReadOptions) => Promise<ReadResult>;
export interface CliDeps {
	modbusRead?: ModbusReader;
}

const json = (code: number, body: Record<string, unknown>): CliResult => ({ code, stdout: JSON.stringify(body, null, 2) + "\n", stderr: "" });
const SWAPS: readonly SwapMode[] = ["None", "Byte", "Word", "Both"];
const TYPES: readonly DataType[] = ["int16", "uint16", "int32", "uint32", "real32"];
const CARD_TYPES = ["int16", "int32", "real32"] as const;

type Opts = Map<string, string>;

/** Splits `--name value` pairs (all options take a value) from positionals. */
function split(args: string[], known: readonly string[]): { opts: Opts; positional: string[] } | string {
	const opts: Opts = new Map();
	const positional: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (!a.startsWith("--")) {
			positional.push(a);
			continue;
		}
		if (!known.includes(a)) {
			return `Unknown option ${a}`;
		}
		const v = args[++i];
		if (v === undefined) {
			return `Missing value for ${a}`;
		}
		opts.set(a, v);
	}
	return { opts, positional };
}

interface Bad {
	error: string;
}
type Parsed<T> = { value: T | undefined } | Bad;

function intOpt(opts: Opts, name: string, min: number, max: number): Parsed<number> {
	const v = opts.get(name);
	if (v === undefined) return { value: undefined };
	if (!/^\d{1,9}$/.test(v) || Number(v) < min || Number(v) > max) {
		return { error: `${name} must be an integer from ${min} to ${max}, got "${v}"` };
	}
	return { value: Number(v) };
}

function enumOpt<T extends string>(opts: Opts, name: string, values: readonly T[]): Parsed<T> {
	const v = opts.get(name);
	if (v === undefined) return { value: undefined };
	const hit = values.find((x) => x.toLowerCase() === v.toLowerCase());
	return hit ? { value: hit } : { error: `${name} must be one of ${values.join(", ")}, got "${v}"` };
}

/** First error of the parsed options, if any. */
const firstBad = (...ps: Array<Parsed<unknown>>): string | undefined => ps.find((p): p is Bad => "error" in p)?.error;

function locateMainSrc(input: string, io: CliIo): string | undefined {
	const lower = input.toLowerCase();
	const mainSrc = lower.endsWith(".src") ? input : path.join(input, "main.src");
	return io.exists(mainSrc) ? mainSrc : undefined;
}

function inferFrom(input: string, io: CliIo, command: string, config: FieldbusCardConfig): { inference: FieldbusInference; mainSrc: string } | CliResult {
	const mainSrc = locateMainSrc(input, io);
	if (!mainSrc) {
		return json(EXIT.READ, { ok: false, command, error: `No main.src found at ${input}` });
	}
	try {
		return { inference: inferFieldbusMap(loadIriteProject(mainSrc, io.readText), config), mainSrc };
	} catch (e) {
		return json(EXIT.READ, { ok: false, command, error: `Cannot load project ${mainSrc}: ${e instanceof Error ? e.message : String(e)}` });
	}
}

interface RevCard {
	slot: number;
	config: FieldbusCardConfig;
	warnings: string[];
	messages: FieldbusMessage[];
	sizeInterpretations: FieldbusSizeInterpretation[];
}

/** The card of `--rev` (slot given, or the lowest slot with a card) mapped to the inference config. */
function cardFromRev(revFile: string, slot: number | undefined, io: CliIo, command: string): RevCard | CliResult {
	const text = io.readText(revFile);
	if (text === undefined) return json(EXIT.READ, { ok: false, command, error: `Cannot read ${revFile}` });
	let cards: FieldbusCard[];
	try {
		cards = readFieldbusCards(parseRev(text));
	} catch (e) {
		return json(EXIT.READ, { ok: false, command, error: `Cannot read ${revFile}: ${e instanceof Error ? e.message : String(e)}` });
	}
	const card = slot === undefined ? cards[0] : cards.find((c) => c.slot === slot);
	if (!card) {
		const have = cards.map((c) => c.slot).join(", ") || "none";
		return json(EXIT.READ, { ok: false, command, error: slot === undefined ? `${revFile} has no fieldbus card configuration` : `${revFile} has no fieldbus card in slot ${slot} (slots with a card: ${have})` });
	}
	const m = fieldbusCardConfig(card);
	const warnings = [...m.warnings];
	if (slot === undefined && cards.length > 1) warnings.push(`${cards.length} slots have a fieldbus card (${cards.map((c) => c.slot).join(", ")}); using slot ${card.slot}, pass --slot to choose`);
	return { slot: card.slot, config: m.config, warnings, messages: m.messages, sizeInterpretations: m.sizeInterpretations };
}

/** Card config for the inference: the `.rev` card (when `--rev`) with the manual options winning. */
function resolveCardConfig(manual: FieldbusCardConfig, rev?: RevCard): FieldbusCardConfig {
	return { ...(rev?.config ?? {}), ...manual };
}

/** `--rev` / `--slot` options -> the card of the `.rev` (none without `--rev`). */
function revSource(opts: Opts, io: CliIo, command: string): { rev?: RevCard; revFile?: string } | CliResult | Bad {
	const revFile = opts.get("--rev");
	const slot = intOpt(opts, "--slot", 1, 6);
	if ("error" in slot) return slot;
	if (revFile === undefined) {
		return slot.value !== undefined ? { error: "--slot needs --rev <file.rev>" } : {};
	}
	const r = cardFromRev(revFile, slot.value, io, command);
	return "code" in r ? r : { rev: r, revFile };
}

function describeCard(card: FieldbusCard) {
	const m = fieldbusCardConfig(card);
	return {
		slot: card.slot,
		hardwareCode: card.hardwareCode ?? null,
		keySet: card.keySet,
		keySetSource: card.keySetSource,
		keys: card.keys.map((k) => ({ key: k.key, value: k.value, line: k.line })),
		editableKeys: fieldbusSpecs(card.keySet).filter((s) => s.editable).map((s) => s.key),
		settings: fieldbusSettings(card),
		config: m.config,
		sizes: m.sizes,
		sizeInterpretations: m.sizeInterpretations,
		messages: m.messages,
		warnings: m.warnings,
	};
}

function runCard(args: string[], io: CliIo): CliResult {
	const command = "fieldbus card";
	const s = split(args, ["--slot"]);
	if (typeof s === "string") return usageFailure(command, undefined, s);
	if (s.positional.length !== 1) return usageFailure(command, undefined, s.positional.length === 0 ? "Missing <file.rev>" : `Unexpected argument "${s.positional[1]}"`);
	const slot = intOpt(s.opts, "--slot", 1, 6);
	if ("error" in slot) return usageFailure(command, undefined, slot.error);
	const file = s.positional[0];
	const bytes = io.readBinary(file);
	if (!bytes) return json(EXIT.READ, { ok: false, command, error: `Cannot read ${file}` });
	let cards: FieldbusCard[];
	try {
		cards = readFieldbusCards(parseRev(bytes.toString("utf8")));
	} catch (e) {
		return json(EXIT.READ, { ok: false, command, error: `Cannot read ${file}: ${e instanceof Error ? e.message : String(e)}` });
	}
	if (slot.value !== undefined) {
		cards = cards.filter((c) => c.slot === slot.value);
		if (cards.length === 0) return json(EXIT.READ, { ok: false, command, file, error: `No fieldbus card configuration in slot ${slot.value}` });
	}
	return json(EXIT.OK, {
		ok: true, command, file, fileHash: sha256(bytes), configHash: readConfigHash(bytes.toString("latin1")) ?? null,
		cards: cards.map(describeCard),
	});
}

function runSet(args: string[], io: CliIo): CliResult {
	const command = "fieldbus set";
	let write = false;
	let dryRun = false;
	let expectHash: string | undefined;
	let slotText: string | undefined;
	const positional: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--write") write = true;
		else if (a === "--dry-run") dryRun = true;
		else if (a === "--expect-hash") {
			const v = args[++i];
			if (v === undefined || !/^[0-9a-fA-F]{64}$/.test(v)) return usageFailure(command, undefined, "--expect-hash needs a SHA-256 as 64 hexadecimal characters");
			expectHash = v;
		} else if (a === "--slot") {
			slotText = args[++i];
			if (slotText === undefined) return usageFailure(command, undefined, "Missing value for --slot");
		} else if (a.startsWith("--")) return usageFailure(command, undefined, `Unknown option ${a}`);
		else positional.push(a);
	}
	if (write && dryRun) return usageFailure(command, undefined, "--write and --dry-run cannot be used together");
	const [file, ...pairs] = positional;
	if (!file) return usageFailure(command, undefined, "Missing <file.rev>");
	if (slotText === undefined) return usageFailure(command, file, "Missing --slot <n>");
	if (!/^[1-6]$/.test(slotText)) return usageFailure(command, file, `--slot must be an integer from 1 to 6, got "${slotText}"`);
	const slot = Number(slotText);
	if (pairs.length === 0) return usageFailure(command, file, "fieldbus set needs at least one KEY=VALUE");
	const edits: FieldbusEdit[] = [];
	for (const p of pairs) {
		const eq = p.indexOf("=");
		if (eq < 1) return usageFailure(command, file, `Expected KEY=VALUE, got "${p}"`);
		edits.push({ slot, key: p.slice(0, eq).toUpperCase(), value: p.slice(eq + 1) });
	}
	return runWriteCommand({
		command, file, write, expectHash, io,
		plan: (original) => {
			let before: FieldbusCard | undefined;
			try {
				before = readFieldbusCards(parseRev(original.toString("utf8"))).find((c) => c.slot === slot);
			} catch (e) {
				throw new Refusal(`Cannot edit the fieldbus card: ${e instanceof Error ? e.message : String(e)}`);
			}
			let plan: ReturnType<typeof planFieldbusSave>;
			try {
				plan = planFieldbusSave(original, edits);
			} catch (e) {
				if (e instanceof FieldbusSaveError) throw new Refusal(e.message);
				throw e;
			}
			if (!plan) return { changes: [], warnings: [] };
			const changes = plan.changes.map((c) => ({
				op: "setKey", slot: c.slot, key: c.key, from: (before ? fieldbusRaw(before, c.key) : undefined) ?? null, to: c.value,
				...(c.derived ? { derived: true } : {}),
			}));
			return { bytes: plan.bytes, changes, warnings: [...plan.warnings] };
		},
	});
}

function runAddCard(args: string[], io: CliIo): CliResult {
	const command = "fieldbus add-card";
	let write = false;
	let dryRun = false;
	let expectHash: string | undefined;
	let slotText: string | undefined;
	const positional: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (a === "--write") write = true;
		else if (a === "--dry-run") dryRun = true;
		else if (a === "--expect-hash") {
			const v = args[++i];
			if (v === undefined || !/^[0-9a-fA-F]{64}$/.test(v)) return usageFailure(command, undefined, "--expect-hash needs a SHA-256 as 64 hexadecimal characters");
			expectHash = v;
		} else if (a === "--slot") {
			slotText = args[++i];
			if (slotText === undefined) return usageFailure(command, undefined, "Missing value for --slot");
		} else if (a.startsWith("--")) return usageFailure(command, undefined, `Unknown option ${a}`);
		else positional.push(a);
	}
	if (write && dryRun) return usageFailure(command, undefined, "--write and --dry-run cannot be used together");
	const [file, ...extra] = positional;
	if (!file) return usageFailure(command, undefined, "Missing <file.rev>");
	if (extra.length > 0) return usageFailure(command, file, `Unexpected argument "${extra[0]}"`);
	if (slotText === undefined) return usageFailure(command, file, "Missing --slot <n>");
	if (!/^[1-6]$/.test(slotText)) return usageFailure(command, file, `--slot must be an integer from 1 to 6, got "${slotText}"`);
	const slot = Number(slotText);
	return runWriteCommand({
		command, file, write, expectHash, io,
		plan: (original) => {
			let plan: ReturnType<typeof planAddFieldbusCard>;
			try {
				plan = planAddFieldbusCard(original.toString("latin1"), slot);
			} catch (e) {
				if (e instanceof FieldbusSaveError) throw new Refusal(e.message);
				throw e;
			}
			return {
				bytes: plan.bytes,
				changes: [
					{ op: "setHardware", slot, from: 0, to: 8 },
					{ op: "addCard", slot, keySet: plan.keySet, keys: plan.inserted },
				],
				warnings: [`Slot ${slot} of HARDWARE becomes Fieldbus (8) and the whole default ${plan.keySet} FB.* block is written; read-only keys keep model defaults until Revolution reads them from the card. Revolution and 1280 acceptance is UNVERIFIED.`],
			};
		},
	});
}

export function runFieldbusCommand(argv: string[], io: CliIo): CliResult {
	const sub = argv[1];
	const command = `fieldbus ${sub ?? ""}`.trim();
	if (sub === "card") return runCard(argv.slice(2), io);
	if (sub === "set") return runSet(argv.slice(2), io);
	if (sub === "add-card") return runAddCard(argv.slice(2), io);
	if (sub !== "map") {
		return usageFailure(command, undefined, sub ? `Unknown fieldbus subcommand "${sub}" (expected map, card, set, add-card)` : "Missing fieldbus subcommand (map, card, set, add-card)");
	}
	const s = split(argv.slice(2), ["--swap", "--register-base", "--output-type", "--output-size", "--input-type", "--input-size", "--rev", "--slot"]);
	if (typeof s === "string") return usageFailure(command, undefined, s);
	if (s.positional.length !== 1) {
		return usageFailure(command, undefined, s.positional.length === 0 ? "Missing <projectDir|main.src>" : `Unexpected argument "${s.positional[1]}"`);
	}
	const swap = enumOpt(s.opts, "--swap", SWAPS);
	const base = intOpt(s.opts, "--register-base", 300001, 465536);
	const outType = enumOpt(s.opts, "--output-type", CARD_TYPES);
	const outSize = intOpt(s.opts, "--output-size", 0, 65535);
	const inType = enumOpt(s.opts, "--input-type", CARD_TYPES);
	const inSize = intOpt(s.opts, "--input-size", 0, 65535);
	const bad = firstBad(swap, base, outType, outSize, inType, inSize);
	if (bad) return usageFailure(command, undefined, bad);
	const val = <T,>(p: Parsed<T>): T | undefined => ("value" in p ? p.value : undefined);
	const [swapV, baseV, outTypeV, outSizeV, inTypeV, inSizeV] = [val(swap), val(base), val(outType), val(outSize), val(inType), val(inSize)];
	const manual: FieldbusCardConfig = {
		...(swapV ? { swap: swapV } : {}),
		...(baseV !== undefined ? { registerBase: baseV } : {}),
		...(outTypeV ? { outputType: outTypeV } : {}),
		...(outSizeV !== undefined ? { outputSize: outSizeV } : {}),
		...(inTypeV ? { inputType: inTypeV } : {}),
		...(inSizeV !== undefined ? { inputSize: inSizeV } : {}),
	};
	const src = revSource(s.opts, io, command);
	if ("error" in src) return usageFailure(command, undefined, src.error);
	if ("code" in src) return src;
	const config = resolveCardConfig(manual, src.rev);
	const r = inferFrom(s.positional[0], io, command, config);
	if ("code" in r) return r;
	return json(EXIT.OK, {
		ok: true, command, project: r.mainSrc, config, ports: r.inference.ports, messages: r.inference.messages ?? [], warnings: r.inference.warnings,
		...(src.rev
			? {
					cardSource: {
						rev: src.revFile, slot: src.rev.slot, warnings: src.rev.warnings, messages: src.rev.messages,
						sizeInterpretations: src.rev.sizeInterpretations,
						sizeVsMap: r.inference.ports.flatMap((pm) => compareSizeWithMap(src.rev!.sizeInterpretations, pm)),
					},
				}
			: {}),
	});
}

const modbusFailure = (command: string, e: ModbusError): CliResult => json(EXIT.READ, { ok: false, command, error: e.message, kind: e.kind, ...("code" in e ? { code: e.code } : {}) });

/** `--base`: a 0-based address (0..65535) or a Modicon 3xxxxx/4xxxxx register (which fixes the function). */
function resolveBase(text: string, fnOpt: string | undefined, name: string): { address: number; fn: 3 | 4; modicon?: number } | string {
	if (!/^\d{1,6}$/.test(text)) return `${name} must be a non-negative integer, got "${text}"`;
	const n = Number(text);
	const fn: 3 | 4 = fnOpt === undefined ? 3 : (Number(fnOpt) as 3 | 4);
	if (n <= 65535) return { address: n, fn };
	let m;
	try {
		m = fromModicon(n);
	} catch {
		return `${name} must be a 0-based address (0..65535) or a Modicon 3xxxxx/4xxxxx register, got "${text}"`;
	}
	if (fnOpt !== undefined && Number(fnOpt) !== m.fn) return `--fn ${fnOpt} contradicts Modicon address ${text} (function ${m.fn})`;
	return { address: m.address, fn: m.fn, modicon: n };
}

/** Type and size of one side of a `.rev` card, for `modbus probe-size`. */
function probeCardSide(revFile: string, slot: number, side: "input" | "output", io: CliIo, command: string): { type: string; size: number } | CliResult {
	const text = io.readText(revFile);
	if (text === undefined) return json(EXIT.READ, { ok: false, command, error: `Cannot read ${revFile}` });
	let cards: FieldbusCard[];
	try {
		cards = readFieldbusCards(parseRev(text));
	} catch (e) {
		return json(EXIT.READ, { ok: false, command, error: `Cannot read ${revFile}: ${e instanceof Error ? e.message : String(e)}` });
	}
	const card = cards.find((c) => c.slot === slot);
	if (!card) return json(EXIT.READ, { ok: false, command, error: `${revFile} has no fieldbus card in slot ${slot} (slots with a card: ${cards.map((c) => c.slot).join(", ") || "none"})` });
	const sec = fieldbusCardConfig(card).sizes[side];
	if (!sec || sec.size === undefined) return json(EXIT.READ, { ok: false, command, error: `Slot ${slot} of ${revFile} has no FB.${side.toUpperCase()}.TYPE/SIZE (key set ${card.keySet})` });
	return { type: sec.type, size: sec.size };
}

/**
 * `modbus probe-size`: READ-ONLY (FC03/FC04, at most 4 reads of 1 register) probe of what `FB.INPUT.SIZE`/`FB.OUTPUT.SIZE` counts.
 * `--base` (the image start) is always required: it is not derivable from the `.rev` (Revolution has no register base).
 */
async function runProbeSize(args: string[], io: CliIo, deps: CliDeps): Promise<CliResult> {
	const command = "modbus probe-size";
	const s = split(args, ["--host", "--port", "--unit", "--fn", "--base", "--type", "--size", "--timeout-ms", "--rev", "--slot", "--side"]);
	if (typeof s === "string") return usageFailure(command, undefined, s);
	if (s.positional.length > 0) return usageFailure(command, undefined, `Unexpected argument "${s.positional[0]}"`);
	const host = s.opts.get("--host");
	if (!host) return usageFailure(command, undefined, "Missing --host <ip>");
	const port = intOpt(s.opts, "--port", 1, 65535);
	const unit = intOpt(s.opts, "--unit", 0, 255);
	const timeout = intOpt(s.opts, "--timeout-ms", 1, 600000);
	const slot = intOpt(s.opts, "--slot", 1, 6);
	const sizeOpt = intOpt(s.opts, "--size", 1, 65535);
	const side = enumOpt(s.opts, "--side", ["input", "output"] as const);
	const typeOpt = enumOpt(s.opts, "--type", PROBE_TYPES);
	const fnOpt = s.opts.get("--fn");
	if (fnOpt !== undefined && fnOpt !== "3" && fnOpt !== "4") return usageFailure(command, undefined, `--fn must be 3 or 4 (read only), got "${fnOpt}"`);
	const bad = firstBad(port, unit, timeout, slot, sizeOpt, side, typeOpt);
	if (bad) return usageFailure(command, undefined, bad);
	const val = <T,>(p: Parsed<T>): T | undefined => ("value" in p ? p.value : undefined);
	const baseText = s.opts.get("--base");
	if (baseText === undefined) return usageFailure(command, undefined, "Missing --base <address> (0-based or Modicon 3xxxxx/4xxxxx)");
	const base = resolveBase(baseText, fnOpt, "--base");
	if (typeof base === "string") return usageFailure(command, undefined, base);
	const revFile = s.opts.get("--rev");
	if (revFile === undefined && (s.opts.has("--slot") || s.opts.has("--side"))) return usageFailure(command, undefined, "--slot and --side need --rev <file.rev>");
	if (revFile !== undefined && (val(slot) === undefined || val(side) === undefined)) return usageFailure(command, undefined, "--rev needs --slot <n> and --side input|output");
	let type: string | undefined = val(typeOpt);
	let size = val(sizeOpt);
	let cardSource: { rev: string; slot: number; side: string } | undefined;
	if (revFile !== undefined && (type === undefined || size === undefined)) {
		const c = probeCardSide(revFile, val(slot) as number, val(side) as "input" | "output", io, command);
		if ("code" in c) return c;
		type ??= c.type;
		size ??= c.size;
	}
	if (revFile !== undefined) cardSource = { rev: revFile, slot: val(slot) as number, side: val(side) as string };
	if (type === undefined) return usageFailure(command, undefined, `Missing --type <${PROBE_TYPES.slice(0, 5).join("|")}> (or --rev/--slot/--side)`);
	if (size === undefined) return usageFailure(command, undefined, "Missing --size <n> (or --rev/--slot/--side)");
	if (registersPerElement(type) === undefined) {
		return usageFailure(command, undefined, PROBE_TYPES.includes(type as ProbeType) ? `--type ${type} is not supported by the probe: an element is less than one 16-bit register` : `Card type ${type} is not one of ${PROBE_TYPES.join(", ")}`);
	}
	let plan;
	try {
		plan = planProbe({ base: base.address, fn: base.fn, type: type as ProbeType, size });
	} catch (e) {
		if (e instanceof ProbeError) return usageFailure(command, undefined, e.message);
		throw e;
	}
	const conn = { host, port: val(port) ?? 502, unit: val(unit) ?? 1, timeoutMs: val(timeout) ?? 2000 };
	const result = await runProbe(plan, deps.modbusRead ?? readRegisters, { host, port: conn.port, unitId: conn.unit, timeoutMs: conn.timeoutMs });
	if (result.allConnectionFailed) {
		return json(EXIT.READ, { ok: false, command, error: result.reads[0].message ?? "Connection failed", kind: "connection", reads: result.reads });
	}
	return json(EXIT.OK, {
		ok: true, command, host, port: conn.port, unit: conn.unit, fn: base.fn, base: base.address,
		baseModicon: base.modicon ?? toModicon(base.fn === 3 ? "holding" : "input", base.address),
		type, size, regsPerElement: plan.regsPerElement, ...(cardSource ? { cardSource } : {}), ...result,
		note: "Evidence only (device): never persisted as a confirmed fact. consistent = the last register answers and the first past it returns exception 02; contradicted = the last returns 02 or the first past answers.",
	});
}

export async function runModbusCommand(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<CliResult> {
	const sub = argv[1];
	if (sub === "write") {
		return usageFailure("modbus write", undefined, "Writes are not supported: rev-cli modbus is read-only (only function codes 3 and 4 are used)");
	}
	const command = `modbus ${sub ?? ""}`.trim();
	if (sub === "probe-size") return runProbeSize(argv.slice(2), io, deps);
	if (sub !== "read") {
		return usageFailure(command, undefined, sub ? `Unknown modbus subcommand "${sub}" (expected read, probe-size)` : "Missing modbus subcommand (read, probe-size)");
	}
	const s = split(argv.slice(2), ["--host", "--port", "--unit", "--fn", "--address", "--count", "--timeout-ms", "--type", "--swap", "--map", "--rev", "--slot"]);
	if (typeof s === "string") return usageFailure(command, undefined, s);
	if (s.positional.length > 0) return usageFailure(command, undefined, `Unexpected argument "${s.positional[0]}"`);
	const host = s.opts.get("--host");
	if (!host) return usageFailure(command, undefined, "Missing --host <ip>");
	const port = intOpt(s.opts, "--port", 1, 65535);
	const unit = intOpt(s.opts, "--unit", 0, 255);
	const fnOpt = s.opts.get("--fn");
	if (fnOpt !== undefined && fnOpt !== "3" && fnOpt !== "4") {
		return usageFailure(command, undefined, `--fn must be 3 or 4 (read only), got "${fnOpt}"`);
	}
	const timeout = intOpt(s.opts, "--timeout-ms", 1, 600000);
	const count = intOpt(s.opts, "--count", 1, MAX_QUANTITY);
	const type = enumOpt(s.opts, "--type", TYPES);
	const swap = enumOpt(s.opts, "--swap", SWAPS);
	const bad = firstBad(port, unit, timeout, count, type, swap);
	if (bad) return usageFailure(command, undefined, bad);
	const mapArg = s.opts.get("--map");
	const read = deps.modbusRead ?? readRegisters;
	const val = <T,>(p: Parsed<T>): T | undefined => ("value" in p ? p.value : undefined);
	const base = { host, port: val(port) ?? 502, unit: val(unit) ?? 1, timeoutMs: val(timeout) ?? 2000 };
	const request = { host, port: base.port, unitId: base.unit, timeoutMs: base.timeoutMs };
	let swapMode: SwapMode = val(swap) ?? "None";

	if (mapArg !== undefined) {
		if (s.opts.has("--address") || s.opts.has("--count") || s.opts.has("--type")) {
			return usageFailure(command, undefined, "--map cannot be combined with --address, --count or --type");
		}
		const src = revSource(s.opts, io, command);
		if ("error" in src) return usageFailure(command, undefined, src.error);
		if ("code" in src) return src;
		const r = inferFrom(mapArg, io, command, resolveCardConfig({}, src.rev));
		if ("code" in r) return r;
		// The card's data swap decodes the values unless --swap was given.
		if (val(swap) === undefined && src.rev?.config.swap) swapMode = src.rev.config.swap;
		const entries: Array<{ entry: FieldbusEntry; first: number }> = [];
		const skipped: string[] = [];
		for (const p of r.inference.ports) {
			if (p.direction !== "toMaster") continue;
			for (const e of p.entries) {
				if (e.registers.first === undefined || e.registers.first < 400001 || e.registers.first > 465536) skipped.push(e.name);
				else entries.push({ entry: e, first: e.registers.first });
			}
		}
		if (entries.length === 0) {
			return json(EXIT.READ, { ok: false, command, error: "The inferred map has no toMaster entry with a Modbus address" });
		}
		const lo = Math.min(...entries.map((x) => x.first));
		const hi = Math.max(...entries.map((x) => x.first + x.entry.registers.count - 1));
		if (hi - lo + 1 > MAX_QUANTITY) {
			return usageFailure(command, undefined, `The inferred toMaster range ${lo}..${hi} needs ${hi - lo + 1} registers (max ${MAX_QUANTITY} per read); use --address and --count`);
		}
		const m = fromModicon(lo);
		const res = await read({ ...request, fn: m.fn, address: m.address, quantity: hi - lo + 1 });
		if (!res.ok) return modbusFailure(command, res.error);
		const values = entries.map(({ entry, first }) => {
			const index = first - lo;
			const t = entry.valueType === "unknown" ? undefined : (entry.valueType as DataType);
			return {
				name: entry.name, slot: entry.slot, register: first, count: entry.registers.count, valueType: entry.valueType,
				raw: res.registers.slice(index, index + entry.registers.count),
				value: t ? decodeValue(res.registers, index, t, swapMode) : null,
			};
		});
		return json(EXIT.OK, { ok: true, command, ...base, fn: m.fn, address: m.address, modicon: lo, count: hi - lo + 1, swap: swapMode, registers: res.registers, values, skipped });
	}

	if (s.opts.has("--rev") || s.opts.has("--slot")) {
		return usageFailure(command, undefined, "--rev and --slot only apply together with --map");
	}
	const addrOpt = s.opts.get("--address");
	if (addrOpt === undefined) return usageFailure(command, undefined, "Missing --address <n> (or --map <projectDir>)");
	const countV = val(count);
	if (countV === undefined) return usageFailure(command, undefined, "Missing --count <n>");
	if (!/^\d{1,6}$/.test(addrOpt)) return usageFailure(command, undefined, `--address must be a non-negative integer, got "${addrOpt}"`);
	const n = Number(addrOpt);
	let fn = fnOpt === undefined ? 3 : Number(fnOpt);
	let address = n;
	if (n > 65535) {
		let m;
		try {
			m = fromModicon(n);
		} catch {
			return usageFailure(command, undefined, `--address must be a 0-based address (0..65535) or a Modicon 3xxxxx/4xxxxx register, got "${addrOpt}"`);
		}
		if (fnOpt !== undefined && Number(fnOpt) !== m.fn) {
			return usageFailure(command, undefined, `--fn ${fnOpt} contradicts Modicon address ${addrOpt} (function ${m.fn})`);
		}
		fn = m.fn;
		address = m.address;
	}
	const dataType = val(type) ?? "uint16";
	const res = await read({ ...request, fn: fn as 3 | 4, address, quantity: countV });
	if (!res.ok) return modbusFailure(command, res.error);
	return json(EXIT.OK, {
		ok: true, command, ...base, fn, address, modicon: toModicon(fn === 3 ? "holding" : "input", address), count: countV,
		type: dataType, swap: swapMode, registers: res.registers, values: decodeAll(res.registers, dataType, swapMode),
	});
}
