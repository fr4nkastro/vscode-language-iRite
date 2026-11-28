/**
 * Maps a `.rev` fieldbus card (`src/rev/fieldbus.ts`) to the `FieldbusCardConfig` the register-map inference
 * takes (feature `odd/tasks/fieldbus-suite.md`, T4). Pure.
 *
 * What is mapped: `FB.BYTESWAP` -> `swap` (SwapMode), `FB.INPUT/OUTPUT.TYPE` -> `inputType`/`outputType` when the
 * type has a register representation (INT16/UINT16 -> int16, INT32/UINT32 -> int32; signedness is not modelled).
 *
 * What is NOT mapped, on purpose: `inputSize`/`outputSize`. `FieldbusCardConfig` documents them as 16-bit
 * registers, but what `FB.*.SIZE` counts is UNCONFIRMED: Revolution's size rules (max 32 for INT32, 128 bytes
 * overall) suggest an element count, while the aura fixture (Int32 size 20, FC03 length 20) fits 16-bit registers.
 * Guessing either way would move register bounds, so the raw size is returned in `sizes`, BOTH readings are
 * returned in `sizeInterpretations` (issue #28, S4) and an `info` message says the unit is unconfirmed.
 * `compareSizeWithMap` checks each reading against an inferred map without choosing one.
 * `registerBase` is never set: Revolution has no register base.
 */
import type { SwapMode } from "../modbus/decode";
import { fieldbusSettings } from "../rev/fieldbus";
import type { FieldbusCard } from "../rev/fieldbus";
import type { FieldbusCardConfig, FieldbusMessage, FieldbusPortMap } from "./inferMap";

const SWAP: Record<string, SwapMode> = { NONE: "None", BYTE: "Byte", WORD: "Word", BOTH: "Both" };
const TYPE: Record<string, NonNullable<FieldbusCardConfig["inputType"]>> = { INT16: "int16", UINT16: "int16", INT32: "int32", UINT32: "int32" };
const SIDE_KEY = { input: "FB.INPUT.SIZE", output: "FB.OUTPUT.SIZE" } as const;

export interface FieldbusCardSizes {
	input?: { type: string; size: number | undefined };
	output?: { type: string; size: number | undefined };
	/** v308 `FB.SIZE` in bytes. */
	bytes?: number;
}

export interface FieldbusSizeInterpretation {
	side: "input" | "output";
	/** Type as stored, e.g. `INT32`. */
	type: string;
	size: number;
	/** `size` read as a number of elements. */
	asElements: { elements: number; registers: number };
	/** `size` read as a number of 16-bit registers (elements may be fractional when the size is odd for a 2-register type). */
	asRegisters: { elements: number; registers: number };
}

export interface FieldbusCardMapping {
	config: FieldbusCardConfig;
	/** Raw sizes as stored, unit UNCONFIRMED (see module header). */
	sizes: FieldbusCardSizes;
	/** Both readings of every side that has a type with a known register width and a size; never picks one. */
	sizeInterpretations: FieldbusSizeInterpretation[];
	/** Texts of the `messages` with severity `warning` (kept for consumers that predate `messages`). */
	warnings: string[];
	/** Warnings plus `info` messages (size unit, size interpretations, v308 size). */
	messages: FieldbusMessage[];
}

/** 16-bit registers per element of a stored type name (`INT16` 1, `INT32` 2, `UINT64` 4, ...); undefined when unknown. */
function registersPerElement(type: string): number | undefined {
	const t = TYPE[type];
	if (t) {
		return t === "int16" ? 1 : 2;
	}
	const bits = /^U?INT(\d+)$/.exec(type);
	const n = bits ? Number(bits[1]) / 16 : NaN;
	return Number.isInteger(n) && n >= 1 ? n : undefined;
}

export function fieldbusCardConfig(card: FieldbusCard): FieldbusCardMapping {
	const s = fieldbusSettings(card);
	const config: FieldbusCardConfig = {};
	const sizes: FieldbusCardSizes = {};
	const sizeInterpretations: FieldbusSizeInterpretation[] = [];
	const messages: FieldbusMessage[] = [];
	const add = (severity: FieldbusMessage["severity"], code: string, text: string): void => {
		messages.push({ severity, code, text });
	};
	const done = (): FieldbusCardMapping => ({
		config, sizes, sizeInterpretations, messages, warnings: messages.filter((m) => m.severity === "warning").map((m) => m.text),
	});
	const swap = SWAP[s.byteSwap];
	if (swap) {
		config.swap = swap;
	} else {
		add("warning", "swap-unmapped", `FB.BYTESWAP#${card.slot} is ${JSON.stringify(s.byteSwap)}, not NONE/WORD/BYTE/BOTH; the swap is not mapped, so decoding uses the default order`);
	}
	if (card.keySet === "v308") {
		sizes.bytes = s.sizeBytes;
		add("info", "size-unit-unconfirmed", `slot ${card.slot}: the v308 key set has no input/output type, so only the swap is mapped; FB.SIZE=${s.sizeBytes} (bytes) is not used for any bounds check and the card setting itself is unchanged`);
		return done();
	}
	if (s.dataFormat !== "IRITE") {
		add("warning", "dataformat-not-irite", `slot ${card.slot}: FB.DATAFORMAT is ${s.dataFormat}; the iRite input/output types and sizes only apply to IRITE, so the map inference ignores them`);
	}
	for (const [side, sec] of [["input", s.input], ["output", s.output]] as const) {
		if (!sec) {
			continue;
		}
		sizes[side] = { type: sec.type, size: sec.size };
		const t = TYPE[sec.type];
		if (t) {
			config[side === "input" ? "inputType" : "outputType"] = t;
		} else {
			add("warning", "type-unmapped", `slot ${card.slot}: FB.${side.toUpperCase()}.TYPE ${sec.type} has no register representation in the map inference; the type is not mapped and 2 registers per slot are assumed`);
		}
		const key = SIDE_KEY[side];
		add("info", "size-unit-unconfirmed", `slot ${card.slot}: ${key}=${sec.size} (${sec.type}) is not used for the bounds check because its unit is unconfirmed; the card setting itself is unchanged`);
		const rpe = registersPerElement(sec.type);
		if (rpe !== undefined && sec.size !== undefined) {
			const it: FieldbusSizeInterpretation = {
				side, type: sec.type, size: sec.size,
				asElements: { elements: sec.size, registers: sec.size * rpe },
				asRegisters: { elements: sec.size / rpe, registers: sec.size },
			};
			sizeInterpretations.push(it);
			add("info", "size-interpretations", `slot ${card.slot}: ${key}=${sec.size} (${sec.type}) reads as ${it.asElements.elements} elements = ${it.asElements.registers} registers, or ${it.asRegisters.registers} registers = ${it.asRegisters.elements} elements; the unit is unconfirmed and neither is chosen`);
		}
	}
	return done();
}

export type SizeConsistency = "fits" | "spare" | "overflow";

export interface SizeReadingCheck {
	status: SizeConsistency;
	/** Registers this reading offers. */
	capacityRegisters: number;
	/** capacity - span; negative on overflow. */
	spareRegisters: number;
}

export interface SizeComparison {
	side: "input" | "output";
	/** Inferred image span: highest used slot and its end register (slot x registers per slot). */
	span: { slots: number; registers: number };
	asElements: SizeReadingCheck;
	asRegisters: SizeReadingCheck;
	message: FieldbusMessage;
}

function check(capacity: number, span: number): SizeReadingCheck {
	return { status: capacity === span ? "fits" : capacity > span ? "spare" : "overflow", capacityRegisters: capacity, spareRegisters: capacity - span };
}

function statusText(c: SizeReadingCheck): string {
	return c.status === "fits"
		? `${c.capacityRegisters} registers, fits exactly`
		: c.status === "spare"
			? `${c.capacityRegisters} registers, ${c.spareRegisters} spare`
			: `${c.capacityRegisters} registers, overflows by ${-c.spareRegisters}`;
}

/**
 * Checks each reading of the card size (`fieldbusCardConfig(...).sizeInterpretations`) against an inferred port map:
 * the side matching the map's direction (toMaster = output, fromMaster = input) is compared with the map's span.
 * Reports fits / spare registers / overflow for both readings and chooses neither (`info` message).
 */
export function compareSizeWithMap(interpretations: FieldbusSizeInterpretation[], portMap: FieldbusPortMap): SizeComparison[] {
	const side = portMap.direction === "toMaster" ? "output" : "input";
	const slots = portMap.entries.reduce((m, e) => Math.max(m, e.slot), 0);
	const count = portMap.entries[0]?.registers.count ?? 2;
	const registers = slots * count;
	return interpretations
		.filter((it) => it.side === side)
		.map((it): SizeComparison => {
			const asElements = check(it.asElements.registers, registers);
			const asRegisters = check(it.asRegisters.registers, registers);
			const text = `${SIDE_KEY[side]}=${it.size} (${it.type}) against the inferred span of ${slots} slots = ${registers} registers: as elements (${it.size} elements): ${statusText(asElements)}; as registers (${it.size} registers): ${statusText(asRegisters)}; the unit is unconfirmed and neither is chosen`;
			return { side, span: { slots, registers }, asElements, asRegisters, message: { severity: "info", code: "size-vs-map", text } };
		});
}
