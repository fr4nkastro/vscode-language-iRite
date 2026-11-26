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
 * Guessing either way would move register bounds, so the raw size is returned in `sizes` and a warning says so.
 * `registerBase` is never set: Revolution has no register base.
 */
import type { SwapMode } from "../modbus/decode";
import { fieldbusSettings } from "../rev/fieldbus";
import type { FieldbusCard } from "../rev/fieldbus";
import type { FieldbusCardConfig } from "./inferMap";

const SWAP: Record<string, SwapMode> = { NONE: "None", BYTE: "Byte", WORD: "Word", BOTH: "Both" };
const TYPE: Record<string, NonNullable<FieldbusCardConfig["inputType"]>> = { INT16: "int16", UINT16: "int16", INT32: "int32", UINT32: "int32" };

export interface FieldbusCardSizes {
	input?: { type: string; size: number | undefined };
	output?: { type: string; size: number | undefined };
	/** v308 `FB.SIZE` in bytes. */
	bytes?: number;
}

export interface FieldbusCardMapping {
	config: FieldbusCardConfig;
	/** Raw sizes as stored, unit UNCONFIRMED (see module header). */
	sizes: FieldbusCardSizes;
	warnings: string[];
}

export function fieldbusCardConfig(card: FieldbusCard): FieldbusCardMapping {
	const s = fieldbusSettings(card);
	const config: FieldbusCardConfig = {};
	const sizes: FieldbusCardSizes = {};
	const warnings: string[] = [];
	const swap = SWAP[s.byteSwap];
	if (swap) {
		config.swap = swap;
	} else {
		warnings.push(`FB.BYTESWAP#${card.slot} is ${JSON.stringify(s.byteSwap)}, not NONE/WORD/BYTE/BOTH; swap not mapped`);
	}
	if (card.keySet === "v308") {
		sizes.bytes = s.sizeBytes;
		warnings.push(`slot ${card.slot}: the v308 key set has no input/output type; only the swap is mapped (FB.SIZE ${s.sizeBytes} is in bytes, not applied)`);
		return { config, sizes, warnings };
	}
	if (s.dataFormat !== "IRITE") {
		warnings.push(`slot ${card.slot}: FB.DATAFORMAT is ${s.dataFormat}; the iRite input/output types and sizes only apply to IRITE`);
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
			warnings.push(`slot ${card.slot}: FB.${side.toUpperCase()}.TYPE ${sec.type} has no register representation in the map inference; type not mapped`);
		}
		warnings.push(`slot ${card.slot}: FB.${side.toUpperCase()}.SIZE ${sec.size} (${sec.type}) not applied: UNCONFIRMED whether it counts elements or 16-bit registers`);
	}
	return { config, sizes, warnings };
}
