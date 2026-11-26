/**
 * `fieldbus map` and `modbus read` of the headless CLI (pure: no `vscode` import; file IO and the Modbus reader are
 * injected). Both are READ-ONLY: `modbus` has no write subcommand (user decision L2 of
 * `odd/tasks/fieldbus-suite.md`: only FC03/FC04) and `modbus write` is refused as a usage error.
 *   fieldbus map  <projectDir|main.src> [--swap S] [--register-base n] [--output-type t] [--output-size n] [--input-type t] [--input-size n]
 *   modbus read   --host ip [--port 502] [--unit 1] [--fn 3|4] --address n --count n [--timeout-ms 2000] [--type t] [--swap S]
 *   modbus read   --host ip --map <projectDir|main.src> [...]   (range of the inferred toMaster entries, decoded by name)
 * Success is JSON on stdout (exit 0); errors are JSON `{ ok:false, command, error }`: 1 not readable / device
 * unreachable or answering with an error, 2 usage.
 */
import * as path from "node:path";
import { inferFieldbusMap } from "../fieldbus";
import type { FieldbusCardConfig, FieldbusEntry, FieldbusInference } from "../fieldbus";
import { loadIriteProject } from "../irite";
import { readRegisters } from "../modbus/client";
import type { ModbusError, ReadOptions, ReadResult } from "../modbus/client";
import { MAX_QUANTITY } from "../modbus/frame";
import { decodeAll, decodeValue, fromModicon, toModicon } from "../modbus/decode";
import type { DataType, SwapMode } from "../modbus/decode";
import type { CliIo, CliResult } from "./revCli";
import { EXIT, usageFailure } from "./writeCore";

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

/**
 * Seam for T6b: the card config will also come from the project's `.rev` (`FB.*` keys). Today only the manual
 * options feed it; a `.rev` source must be merged here with the manual options winning.
 */
function resolveCardConfig(manual: FieldbusCardConfig): FieldbusCardConfig {
	return manual;
}

export function runFieldbusCommand(argv: string[], io: CliIo): CliResult {
	const sub = argv[1];
	const command = `fieldbus ${sub ?? ""}`.trim();
	if (sub !== "map") {
		return usageFailure(command, undefined, sub ? `Unknown fieldbus subcommand "${sub}" (expected map)` : "Missing fieldbus subcommand (map)");
	}
	const s = split(argv.slice(2), ["--swap", "--register-base", "--output-type", "--output-size", "--input-type", "--input-size"]);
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
	const config = resolveCardConfig(manual);
	const r = inferFrom(s.positional[0], io, command, config);
	if ("code" in r) return r;
	return json(EXIT.OK, { ok: true, command, project: r.mainSrc, config, ports: r.inference.ports, warnings: r.inference.warnings });
}

const modbusFailure = (command: string, e: ModbusError): CliResult => json(EXIT.READ, { ok: false, command, error: e.message, kind: e.kind, ...("code" in e ? { code: e.code } : {}) });

export async function runModbusCommand(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<CliResult> {
	const sub = argv[1];
	if (sub === "write") {
		return usageFailure("modbus write", undefined, "Writes are not supported: rev-cli modbus is read-only (only function codes 3 and 4 are used)");
	}
	const command = `modbus ${sub ?? ""}`.trim();
	if (sub !== "read") {
		return usageFailure(command, undefined, sub ? `Unknown modbus subcommand "${sub}" (expected read)` : "Missing modbus subcommand (read)");
	}
	const s = split(argv.slice(2), ["--host", "--port", "--unit", "--fn", "--address", "--count", "--timeout-ms", "--type", "--swap", "--map"]);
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
	const swapMode = val(swap) ?? "None";

	if (mapArg !== undefined) {
		if (s.opts.has("--address") || s.opts.has("--count") || s.opts.has("--type")) {
			return usageFailure(command, undefined, "--map cannot be combined with --address, --count or --type");
		}
		const r = inferFrom(mapArg, io, command, resolveCardConfig({}));
		if ("code" in r) return r;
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
