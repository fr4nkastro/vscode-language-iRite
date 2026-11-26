/**
 * Fieldbus option-card configuration of a `.rev` (feature `odd/tasks/fieldbus-suite.md`, T4 / S1).
 * Pure module: no `vscode` import. Facts, enums, defaults and ranges: `docs/rev-format.md` "Fieldbus".
 *
 * Reading: `readFieldbusCards(parseRev(...))` returns one card per slot (1..6) that has `FB.*#<slot>` lines. Every
 * key value is kept verbatim (read-only keys, a single space, unknown keys); the key set (`v308` 5 keys or
 * `v309/v310` 42 keys) is decided from the keys present, falling back to `ChildAssembly`.
 *
 * Validation (`checkFieldbusEdits`) mirrors the designer: enum membership, IPv4 dotted quad, names 1..32,
 * node address ranges and the per-type size rule (round UP to a multiple, then clamp to the max; a value that
 * cannot be parsed becomes the multiple). Normalization is returned together with a warning, never silent.
 *
 * Writing lives in `./fieldbusSave` (patch of existing `FB.*#<slot>` values only; no card is added or removed and
 * `HARDWARE` is never touched); adding a card to a free slot lives in `./fieldbusAdd`.
 */
import type { RevModel } from "./index";

export type FieldbusKeySet = "v308" | "v310";
export type FieldKind = "list" | "string" | "int";

export interface FieldbusFieldSpec {
	/** Key without the `#slot` suffix, e.g. `FB.INPUT.SIZE`. */
	key: string;
	kind: FieldKind;
	default: string;
	/** Machine tokens for `list` kinds. */
	enum?: readonly string[];
	/** int range, or string length range. */
	min?: number;
	max?: number;
	editable: boolean;
}

const OFF_ON = ["OFF", "ON"] as const;
export const FIELDBUS_SWAP_VALUES = ["NONE", "WORD", "BYTE", "BOTH"] as const;
export const FIELDBUS_DATA_TYPES = ["BOOL", "INT8", "INT16", "INT32", "UINT8", "UINT16", "UINT32", "CHAR", "UINT64"] as const;
export type FieldbusDataType = (typeof FIELDBUS_DATA_TYPES)[number];

const list = (key: string, def: string, values: readonly string[], editable = false): FieldbusFieldSpec => ({ key, kind: "list", default: def, enum: values, editable });
const str = (key: string, def: string, min: number, max: number, editable = false): FieldbusFieldSpec => ({ key, kind: "string", default: def, min, max, editable });
const int = (key: string, def: number, min: number, max: number, editable = false): FieldbusFieldSpec => ({ key, kind: "int", default: String(def), min, max, editable });

/** v309/v310 model, in model (= file) order. */
export const FIELDBUS_V310_KEYS: readonly FieldbusFieldSpec[] = [
	list("FB.DATAFORMAT", "STANDARD", ["STANDARD", "AOP", "IRITE"], true),
	list("FB.BYTESWAP", "NONE", FIELDBUS_SWAP_VALUES, true),
	list("FB.NETWORK.DHCP", "OFF", OFF_ON, true),
	str("FB.NETWORK.IPADDRESS", "0.0.0.0", 0, 15, true),
	str("FB.NETWORK.SUBNETMASK", "255.255.255.0", 0, 15, true),
	str("FB.NETWORK.GATEWAY", "0.0.0.0", 0, 15, true),
	str("FB.INPUT.NAME", "Input Data", 1, 32, true),
	list("FB.INPUT.TYPE", "UINT32", FIELDBUS_DATA_TYPES, true),
	int("FB.INPUT.SIZE", 4, 1, 1024, true),
	str("FB.OUTPUT.NAME", "Output Data", 1, 32, true),
	list("FB.OUTPUT.TYPE", "UINT32", FIELDBUS_DATA_TYPES, true),
	int("FB.OUTPUT.SIZE", 4, 1, 1024, true),
	int("FB.DEVICENET.NODEADDRESS", 63, 1, 64, true),
	int("FB.PROFIBUS.NODEADDRESS", 126, 1, 126, true),
	list("FB.PROFINET.S2REDUNDANCY", "OFF", OFF_ON, true),
	str("FB.PRODUCTNAME", "", 0, 32),
	list("FB.NETWORKTYPE", "NONE", ["NONE", "PROFIBUS", "DEVICENET", "MODBUSTCP", "PROFINET", "ETHERNETIP", "ETHERCAT", "POWERLINK"]),
	list("FB.MODULETYPE", "NONE", ["NONE", "M30", "M40", "NETX90"]),
	list("FB.OUTPUT.WEIGHT.TYPE", "INT32", ["INT32", "FLOAT"]),
	list("FB.DEVICENET.NODEADDRESS.AUTODETECT", "OFF", OFF_ON),
	int("FB.DEVICENET.DEVICETYPE", 0, 0, 65535),
	int("FB.DEVICENET.PRODUCTCODE", 0, 0, 65535),
	int("FB.DEVICENET.SERIALNUMBER", 0, 0, 2147483647),
	int("FB.DEVICENET.VENDORID", 0, 0, 65535),
	int("FB.ETHERCAT.PRODUCTCODE", 0, 0, 2147483647),
	int("FB.ETHERCAT.REVISION", 0, 0, 2147483647),
	int("FB.ETHERCAT.VENDORID", 0, 0, 2147483647),
	int("FB.ETHERNETIP.DEVICETYPE", 0, 0, 65535),
	int("FB.ETHERNETIP.PRODUCTCODE", 0, 0, 65535),
	int("FB.ETHERNETIP.SERIALNUMBER", 0, 0, 2147483647),
	int("FB.ETHERNETIP.VENDORID", 0, 0, 65535),
	str("FB.MODBUS.PRODUCTCODE", "", 0, 32),
	str("FB.MODBUS.VENDORNAME", "", 0, 32),
	str("FB.MODBUS.VENDORURL", "", 0, 32),
	int("FB.PROFIBUS.BUFFERMODE", 0, 0, 1),
	int("FB.PROFIBUS.IDENTNUMBER", 0, 0, 65535),
	int("FB.PROFIBUS.MANUFACTURERID", 0, 0, 65535),
	str("FB.PROFIBUS.ORDERID", "", 0, 25),
	str("FB.PROFIBUS.SERIALNUMBER", "", 0, 25),
	list("FB.PROFIBUS.SSAENABLED", "OFF", OFF_ON),
	int("FB.PROFINET.DEVICEID", 0, 0, 65535),
	int("FB.PROFINET.VENDORID", 0, 0, 65535),
];

/** v306..v308 model (v301..v305 lack `FB.DATAFORMAT`). `FB.SIZE` is in BYTES, 0 = disabled. */
export const FIELDBUS_V308_KEYS: readonly FieldbusFieldSpec[] = [
	list("FB.BYTESWAP", "NONE", FIELDBUS_SWAP_VALUES, true),
	list("FB.DATAFORMAT", "STANDARD", ["STANDARD", "EXTENDED"], true),
	int("FB.SIZE", 0, 0, 128, true),
	int("FB.DVCNET", 63, 1, 64, true),
	int("FB.PRFBUS", 126, 1, 126, true),
];

export function fieldbusSpecs(keySet: FieldbusKeySet): readonly FieldbusFieldSpec[] {
	return keySet === "v308" ? FIELDBUS_V308_KEYS : FIELDBUS_V310_KEYS;
}

export interface FieldbusKeyValue {
	/** Key without suffix, e.g. `FB.SIZE`. */
	key: string;
	/** XML-decoded value, verbatim (never trimmed). */
	value: string;
	/** 1-based line in the (BOM-stripped) file. */
	line: number;
}

export interface FieldbusCard {
	/** 1..6 */
	slot: number;
	keySet: FieldbusKeySet;
	keySetSource: "keys" | "childAssembly" | "default";
	/** All `FB.*#slot` entries in file order. */
	keys: FieldbusKeyValue[];
	/** `HARDWARE` code of the slot when the line is present (8 = fieldbus). */
	hardwareCode?: number;
}

const SHARED = new Set(["FB.BYTESWAP", "FB.DATAFORMAT"]);
const V308_ONLY = new Set(["FB.SIZE", "FB.DVCNET", "FB.PRFBUS"]);
const V310_ONLY = new Set(FIELDBUS_V310_KEYS.map(s => s.key).filter(k => !SHARED.has(k)));

function detectKeySet(keys: readonly string[], childAssembly: string | undefined): { keySet: FieldbusKeySet; source: FieldbusCard["keySetSource"] } {
	if (keys.some(k => V310_ONLY.has(k))) {
		return { keySet: "v310", source: "keys" };
	}
	if (keys.some(k => V308_ONLY.has(k))) {
		return { keySet: "v308", source: "keys" };
	}
	const v = /\.v(\d+)\b/i.exec(childAssembly ?? "");
	if (v) {
		return { keySet: Number(v[1]) >= 309 ? "v310" : "v308", source: "childAssembly" };
	}
	return { keySet: "v308", source: "default" };
}

/** Key set a file of this `ChildAssembly` uses (`v309+` -> `v310`, otherwise `v308`), as `readFieldbusCards` falls back to. */
export function fieldbusKeySetFor(childAssembly: string | undefined): FieldbusKeySet {
	return detectKeySet([], childAssembly).keySet;
}

/** Every slot of the `.rev` that carries `FB.*#<slot>` lines (slot 1..6), ascending. */
export function readFieldbusCards(rev: RevModel): FieldbusCard[] {
	const bySlot = new Map<number, FieldbusKeyValue[]>();
	let hardware: number[] | undefined;
	for (const e of rev.config) {
		if (e.key === "HARDWARE" && e.index === undefined) {
			hardware = e.value.split(",").map(t => Number(t.trim()));
		} else if (e.key.startsWith("FB.") && e.index !== undefined && e.index >= 1 && e.index <= 6) {
			const list = bySlot.get(e.index) ?? [];
			list.push({ key: e.key, value: e.value, line: e.line });
			bySlot.set(e.index, list);
		}
	}
	return [...bySlot.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([slot, keys]) => {
			const d = detectKeySet(keys.map(k => k.key), rev.header.childAssembly);
			const card: FieldbusCard = { slot, keySet: d.keySet, keySetSource: d.source, keys };
			const code = hardware?.[slot - 1];
			if (code !== undefined && Number.isFinite(code)) {
				card.hardwareCode = code;
			}
			return card;
		});
}

/** Raw stored value of `key` (no suffix), `undefined` when the card has no such line. */
export function fieldbusRaw(card: FieldbusCard, key: string): string | undefined {
	return card.keys.find(k => k.key === key)?.value;
}

/** Stored value, or the model default when the line is absent (Revolution loads missing keys as the default). */
export function fieldbusValue(card: FieldbusCard, key: string): string {
	return fieldbusRaw(card, key) ?? fieldbusSpecs(card.keySet).find(s => s.key === key)?.default ?? "";
}

function intOf(card: FieldbusCard, key: string): number | undefined {
	const t = fieldbusValue(card, key);
	return /^-?\d+$/.test(t.trim()) ? Number(t) : undefined;
}

export interface FieldbusDataSection {
	name: string;
	type: string;
	/** undefined when the stored value is not an integer. */
	size: number | undefined;
}

/** Typed view of the editable fields (strings stay raw tokens; absent keys read as the model default). */
export interface FieldbusSettings {
	keySet: FieldbusKeySet;
	dataFormat: string;
	byteSwap: string;
	/** v310 only */
	dhcp?: string;
	ipAddress?: string;
	subnetMask?: string;
	gateway?: string;
	input?: FieldbusDataSection;
	output?: FieldbusDataSection;
	s2Redundancy?: string;
	/** v308 `FB.SIZE`, bytes. */
	sizeBytes?: number;
	deviceNetNode: number | undefined;
	profibusNode: number | undefined;
}

export function fieldbusSettings(card: FieldbusCard): FieldbusSettings {
	const v = (k: string) => fieldbusValue(card, k);
	const base = { keySet: card.keySet, dataFormat: v("FB.DATAFORMAT"), byteSwap: v("FB.BYTESWAP") };
	if (card.keySet === "v308") {
		return { ...base, sizeBytes: intOf(card, "FB.SIZE"), deviceNetNode: intOf(card, "FB.DVCNET"), profibusNode: intOf(card, "FB.PRFBUS") };
	}
	return {
		...base,
		dhcp: v("FB.NETWORK.DHCP"),
		ipAddress: v("FB.NETWORK.IPADDRESS"),
		subnetMask: v("FB.NETWORK.SUBNETMASK"),
		gateway: v("FB.NETWORK.GATEWAY"),
		input: { name: v("FB.INPUT.NAME"), type: v("FB.INPUT.TYPE"), size: intOf(card, "FB.INPUT.SIZE") },
		output: { name: v("FB.OUTPUT.NAME"), type: v("FB.OUTPUT.TYPE"), size: intOf(card, "FB.OUTPUT.SIZE") },
		s2Redundancy: v("FB.PROFINET.S2REDUNDANCY"),
		deviceNetNode: intOf(card, "FB.DEVICENET.NODEADDRESS"),
		profibusNode: intOf(card, "FB.PROFIBUS.NODEADDRESS"),
	};
}

// ---------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------

/** Designer size rule per data type: multiple and max (elements; the unit is UNCONFIRMED, see `cardConfig`). */
export const FIELDBUS_SIZE_RULES: Record<FieldbusDataType, { multiple: number; max: number }> = {
	BOOL: { multiple: 32, max: 1024 },
	INT8: { multiple: 4, max: 128 },
	UINT8: { multiple: 4, max: 128 },
	CHAR: { multiple: 4, max: 128 },
	INT16: { multiple: 2, max: 64 },
	UINT16: { multiple: 2, max: 64 },
	INT32: { multiple: 1, max: 32 },
	UINT32: { multiple: 1, max: 32 },
	UINT64: { multiple: 1, max: 16 },
};

export interface Normalized<T> {
	value: T;
	/** Set when the normalized value differs from the input. */
	warning?: string;
}

/**
 * Designer behavior: parse, round UP to the next multiple, clamp to the max; below 1 or unparseable becomes the
 * multiple. `input` is the typed text.
 */
export function normalizeFieldbusSize(type: FieldbusDataType, input: string | number): Normalized<number> {
	const { multiple, max } = FIELDBUS_SIZE_RULES[type];
	const text = String(input).trim();
	const parsed = /^[+-]?\d+$/.test(text) ? Number(text) : undefined;
	let value: number;
	if (parsed === undefined || parsed < 1) {
		value = multiple;
	} else {
		value = Math.min(Math.ceil(parsed / multiple) * multiple, max);
	}
	if (String(input) === String(value)) {
		return { value };
	}
	return { value, warning: `size ${JSON.stringify(String(input))} for ${type} adjusted to ${value} (multiple of ${multiple}, max ${max})` };
}

/** v308 `FB.SIZE` (bytes): 0 = disabled; a positive value is rounded up to a multiple of 4 and clamped at 128. */
export function normalizeFieldbusSizeV308(input: string | number): Normalized<number> | { error: string } {
	const text = String(input).trim();
	if (!/^[+-]?\d+$/.test(text) || Number(text) < 0) {
		return { error: `FB.SIZE must be an integer 0..128, got ${JSON.stringify(String(input))}` };
	}
	const n = Number(text);
	const value = n === 0 ? 0 : Math.min(Math.ceil(n / 4) * 4, 128);
	return String(input) === String(value) ? { value } : { value, warning: `FB.SIZE ${JSON.stringify(String(input))} adjusted to ${value} (multiple of 4, max 128)` };
}

/** Four decimal fields 0..255, up to 3 digits each (`001` passes, as in the designer). */
export function isIpv4(text: string): boolean {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
	return !!m && m.slice(1).every(p => Number(p) <= 255);
}

export interface FieldbusEdit {
	slot: number;
	/** Key without suffix, e.g. `FB.INPUT.SIZE`. */
	key: string;
	value: string | number;
}

export interface CheckedFieldbusEdit {
	slot: number;
	key: string;
	/** What the caller asked for. */
	input: string;
	/** Normalized value to store. */
	value: string;
	/** True when `value` equals what the file stores now (no write needed). */
	unchanged: boolean;
	/** True for a size re-applied because its type changed (not requested by the caller). */
	derived?: boolean;
	warnings: string[];
}

export interface FieldbusEditResult {
	edits: CheckedFieldbusEdit[];
	warnings: string[];
	/** Any error means nothing may be written. */
	errors: string[];
}

function isType(t: string): t is FieldbusDataType {
	return (FIELDBUS_DATA_TYPES as readonly string[]).includes(t);
}

/**
 * Validates and normalizes edits against one card. Cross-field rules use the edited value when present, else the
 * stored one: a size is normalized with the effective type, and a type change re-applies the rule to the stored
 * size (a derived edit with a warning). Read-only or unknown keys, and keys the card has no line for, are errors.
 */
export function checkFieldbusEdits(card: FieldbusCard, edits: readonly FieldbusEdit[]): FieldbusEditResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const out: CheckedFieldbusEdit[] = [];
	const specs = fieldbusSpecs(card.keySet);
	const pending = new Map<string, string>();
	for (const e of edits) {
		pending.set(e.key, String(e.value));
	}
	const effective = (k: string): string => pending.get(k) ?? fieldbusValue(card, k);

	const seen = new Set<string>();
	for (const e of edits) {
		const label = `${e.key}#${e.slot}`;
		const input = String(e.value);
		const w: string[] = [];
		const fail = (msg: string) => errors.push(`${label}: ${msg}`);
		if (e.slot !== card.slot) {
			fail(`edit belongs to slot ${e.slot}, card is slot ${card.slot}`);
			continue;
		}
		if (seen.has(e.key)) {
			fail("edited twice");
			continue;
		}
		seen.add(e.key);
		const spec = specs.find(s => s.key === e.key);
		if (!spec) {
			fail(`not a ${card.keySet} fieldbus key`);
			continue;
		}
		if (!spec.editable) {
			fail("read-only (reported by the card), never edited");
			continue;
		}
		if (fieldbusRaw(card, e.key) === undefined) {
			fail("the card has no such line; adding keys is not supported");
			continue;
		}
		if (/[\r\n]/.test(input)) {
			fail("value must be a single line");
			continue;
		}
		let value = input;
		if (spec.kind === "list") {
			if (!spec.enum!.includes(input)) {
				fail(`${JSON.stringify(input)} is not one of ${spec.enum!.join(", ")}`);
				continue;
			}
		} else if (spec.kind === "string") {
			if (/^FB\.NETWORK\./.test(e.key)) {
				if (!isIpv4(input)) {
					fail(`${JSON.stringify(input)} is not a dotted-quad IPv4 address (four numbers 0..255)`);
					continue;
				}
			} else if (input.length < spec.min! || input.length > spec.max!) {
				fail(`length ${input.length} outside ${spec.min}..${spec.max}`);
				continue;
			}
		} else if (e.key === "FB.SIZE") {
			const r = normalizeFieldbusSizeV308(input);
			if ("error" in r) {
				fail(r.error);
				continue;
			}
			value = String(r.value);
			if (r.warning) {
				w.push(r.warning);
			}
		} else if (/\.SIZE$/.test(e.key)) {
			const type = effective(e.key.replace(/SIZE$/, "TYPE"));
			if (!isType(type)) {
				fail(`stored type ${JSON.stringify(type)} is unknown, cannot apply the size rule`);
				continue;
			}
			const r = normalizeFieldbusSize(type, input);
			value = String(r.value);
			if (r.warning) {
				w.push(r.warning);
			}
		} else {
			if (!/^[+-]?\d+$/.test(input.trim())) {
				fail(`${JSON.stringify(input)} is not an integer`);
				continue;
			}
			const n = Number(input);
			if (n < spec.min! || n > spec.max!) {
				fail(`${n} outside ${spec.min}..${spec.max}`);
				continue;
			}
			value = String(n);
			if (value !== input) {
				w.push(`value ${JSON.stringify(input)} normalized to ${value}`);
			}
		}
		out.push({ slot: card.slot, key: e.key, input, value, unchanged: value === fieldbusRaw(card, e.key), warnings: w });
	}

	// A type change re-applies the size rule to the stored size.
	for (const side of ["INPUT", "OUTPUT"]) {
		const typeKey = `FB.${side}.TYPE`;
		const sizeKey = `FB.${side}.SIZE`;
		if (card.keySet !== "v310" || !pending.has(typeKey) || pending.has(sizeKey) || fieldbusRaw(card, sizeKey) === undefined) {
			continue;
		}
		const type = pending.get(typeKey)!;
		if (!isType(type) || errors.some(x => x.startsWith(`${typeKey}#`))) {
			continue;
		}
		const r = normalizeFieldbusSize(type, fieldbusRaw(card, sizeKey)!);
		if (r.warning) {
			out.push({ slot: card.slot, key: sizeKey, input: fieldbusRaw(card, sizeKey)!, value: String(r.value), unchanged: false, derived: true, warnings: [`${r.warning} because ${typeKey} changed`] });
		}
	}

	// Context warnings (the designer hides or disables these groups, it does not reject the values).
	const touched = (re: RegExp) => out.some(o => re.test(o.key) && !o.unchanged);
	if (card.keySet === "v310") {
		if (touched(/^FB\.(INPUT|OUTPUT)\./) && effective("FB.DATAFORMAT") !== "IRITE") {
			warnings.push("input/output name, type and size are only used by Revolution when FB.DATAFORMAT is IRITE");
		}
		if (touched(/^FB\.NETWORK\.(IPADDRESS|SUBNETMASK|GATEWAY)$/) && effective("FB.NETWORK.DHCP") === "ON") {
			warnings.push("IP, subnet and gateway are disabled in Revolution while FB.NETWORK.DHCP is ON");
		}
		if (effective("FB.DATAFORMAT") === "IRITE" && (effective("FB.INPUT.TYPE") !== "UINT32" || effective("FB.OUTPUT.TYPE") !== "UINT32")) {
			warnings.push("with FB.DATAFORMAT IRITE Revolution forces both types to UINT32 when it sends to the indicator (UNCONFIRMED effect on the stored file)");
		}
	}
	for (const o of out) {
		warnings.push(...o.warnings.map(x => `${o.key}#${o.slot}: ${x}`));
	}
	return { edits: out, warnings, errors };
}
