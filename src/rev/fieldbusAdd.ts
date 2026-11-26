/**
 * Add a fieldbus option card to a `.rev` (feature `odd/tasks/fieldbus-suite.md`, T7 / S7). Pure module with
 * injected IO for the save workflow: no `vscode` import.
 *
 * What Revolution does when a card is added (`docs/rev-format.md` "Fieldbus", "Card added, never configured"):
 * the slot's `HARDWARE` value goes from 0 to 8 (Fieldbus) and the first save writes the whole default block
 * `FB.<key>#<slot>=<default>` of the file's key set, in model order. This planner does exactly that:
 *   - key set: `ChildAssembly` (`v309+` -> 42 keys, otherwise the 5 v308 keys); the specs and defaults are the
 *     ones of `./fieldbus` (never duplicated here);
 *   - position: ascending slot order among existing `FB.*` blocks; with none, after the last `EDP.*` /
 *     `IQUBE.UPDATE*` line and before the first `STRM.*` line (Revolution's comm-port / stream order). Fallbacks:
 *     only `STRM.*` -> right before it; only comm ports -> right after the last; neither -> right after the
 *     `HARDWARE` line (UNCONFIRMED: no sample lacks both);
 *   - every other byte survives (BOM, line endings, escaping); `ConfigHash` is recomputed (`./configHash`).
 * A slot that holds any non-zero code is never replaced; a missing/malformed `HARDWARE` line, a duplicate one or
 * leftover `FB.*#<slot>` lines are refused with an explanation (`FieldbusSaveError`), the input is never mutated.
 * Unverified in Revolution / on a 1280 until checked manually.
 */
import type { RevModel } from "./index";
import { parseRev } from "./index";
import { computeConfigHash, readConfigHash, rewriteConfigHash } from "./configHash";
import { fieldbusKeySetFor, fieldbusRaw, fieldbusSpecs, readFieldbusCards } from "./fieldbus";
import type { FieldbusCard, FieldbusKeySet } from "./fieldbus";
import { FieldbusSaveError } from "./fieldbusSave";
import type { FieldbusSaveIO, FieldbusSaveOptions } from "./fieldbusSave";

/** `HARDWARE` code of a fieldbus card. */
export const HARDWARE_FIELDBUS = 8;

export interface FieldbusAddPlan {
	slot: number;
	keySet: FieldbusKeySet;
	/** Number of `FB.*` lines inserted. */
	inserted: number;
	/** New file as a byte-per-char (latin1) string. */
	text: string;
	bytes: Buffer;
	/** Every card of the new file (the added one included). */
	cards: FieldbusCard[];
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const eolOf = (l: string): string => /\r?\n$/.exec(l)?.[0] ?? "";
const parseText = (latin1: string): RevModel => parseRev(Buffer.from(latin1, "latin1").toString("utf8"));
const HARDWARE_VALUE = /^\d+(,\d+){5}$/;

/** Slots (1..6) whose `HARDWARE` code is 0. Empty when the line is missing or not six numbers. */
export function freeHardwareSlots(rev: RevModel): number[] {
	const hw = rev.config.filter((e) => e.key === "HARDWARE" && e.index === undefined);
	if (hw.length !== 1 || !HARDWARE_VALUE.test(hw[0].value)) {
		return [];
	}
	return hw[0].value.split(",").flatMap((t, i) => (Number(t) === 0 ? [i + 1] : []));
}

function lineKey(l: string): { key: string; index?: number } | undefined {
	const m = /^([^=#\r\n]+)(?:#(\d+))?=/.exec(l);
	return m ? { key: m[1], ...(m[2] !== undefined ? { index: Number(m[2]) } : {}) } : undefined;
}

/**
 * Plans adding a fieldbus card at `slot` (1..6) to the byte-per-char text of a `.rev`. Throws `FieldbusSaveError`
 * (nothing changes) when the slot is not free or the file cannot take the card; the result is read back and
 * checked (`ConfigHash`, one new card with all defaults, nothing else different) before it is returned.
 */
export function planAddFieldbusCard(text: string, slot: number): FieldbusAddPlan {
	if (!Number.isInteger(slot) || slot < 1 || slot > 6) {
		throw new FieldbusSaveError(`Slot must be an integer from 1 to 6, got ${String(slot)}`);
	}
	const configs = [...text.matchAll(/<Config>([\s\S]*?)<\/Config>/g)];
	if (configs.length !== 1) {
		throw new FieldbusSaveError("Ambiguous Config boundary: the file needs exactly one <Config> block");
	}
	const body = configs[0][1];
	const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const hwAt = lines.flatMap((l, i) => (l.startsWith("HARDWARE=") ? [i] : []));
	if (hwAt.length === 0) {
		throw new FieldbusSaveError("The HARDWARE line is missing, so the slot list is unknown; nothing was changed");
	}
	if (hwAt.length > 1) {
		throw new FieldbusSaveError("The file has more than one HARDWARE line; nothing was changed");
	}
	const hwLine = lines[hwAt[0]];
	const hwEol = eolOf(hwLine);
	const hwValue = hwLine.slice("HARDWARE=".length, hwLine.length - hwEol.length);
	if (!HARDWARE_VALUE.test(hwValue)) {
		throw new FieldbusSaveError(`The HARDWARE line is malformed (${JSON.stringify(hwValue)}): expected six comma-separated decimal numbers`);
	}
	const codes = hwValue.split(",");
	if (Number(codes[slot - 1]) !== 0) {
		throw new FieldbusSaveError(`Slot ${slot} is not free: HARDWARE holds code ${codes[slot - 1]} there and an existing card is never replaced`);
	}
	if (lines.some((l) => {
		const k = lineKey(l);
		return k !== undefined && k.key.startsWith("FB.") && k.index === slot;
	})) {
		throw new FieldbusSaveError(`Slot ${slot} already has FB.* lines although HARDWARE says it is free; remove them or fix HARDWARE first`);
	}

	const keySet = fieldbusKeySetFor(parseText(text).header.childAssembly);
	const eol = hwEol || lines.map(eolOf).find((e) => e !== "") || "\r\n";
	const block = fieldbusSpecs(keySet).map((sp) => `${sp.key}#${slot}=${Buffer.from(esc(sp.default), "utf8").toString("latin1")}${eol}`);

	// Insert position (index into `lines`).
	const meta = lines.map(lineKey);
	const fb = meta.flatMap((k, i) => (k && k.key.startsWith("FB.") && k.index !== undefined && k.index >= 1 && k.index <= 6 ? [{ i, slot: k.index }] : []));
	let at: number;
	if (fb.length) {
		const lower = fb.filter((x) => x.slot < slot);
		at = lower.length ? Math.max(...lower.map((x) => x.i)) + 1 : Math.min(...fb.map((x) => x.i));
	} else {
		const ports = meta.flatMap((k, i) => (k && (k.key.startsWith("EDP.") || k.key.startsWith("IQUBE.UPDATE")) ? [i] : []));
		const strm = meta.findIndex((k) => k?.key.startsWith("STRM.") === true);
		if (ports.length) {
			at = Math.max(...ports) + 1;
			if (strm !== -1 && strm < at) {
				at = strm;
			}
		} else {
			at = strm !== -1 ? strm : hwAt[0] + 1;
		}
	}

	const out = lines.slice();
	out[hwAt[0]] = `HARDWARE=${codes.map((c, i) => (i === slot - 1 ? String(HARDWARE_FIELDBUS) : c)).join(",")}${hwEol}`;
	const insert = block.slice();
	if (at > 0 && eolOf(out[at - 1]) === "") {
		// The line before the block is the file's last line and has no newline: terminate it, not the block.
		out[at - 1] += eol;
		insert[insert.length - 1] = insert[insert.length - 1].slice(0, -eol.length);
	}
	out.splice(at, 0, ...insert);

	const start = configs[0].index! + "<Config>".length;
	const patched = text.slice(0, start) + out.join("") + text.slice(start + body.length);
	if (readConfigHash(patched) === undefined) {
		throw new FieldbusSaveError("Missing ConfigHash");
	}
	const next = rewriteConfigHash(patched);
	const bytes = Buffer.from(next, "latin1");
	validateFieldbusAddReadback(Buffer.from(text, "latin1"), bytes, slot, keySet);
	return { slot, keySet, inserted: block.length, text: next, bytes, cards: readFieldbusCards(parseText(next)) };
}

/**
 * Readback: stored `ConfigHash` matches the content, the reader returns the card of `slot` with every default
 * value and HARDWARE code 8, and apart from that line and the inserted block the config entries are identical.
 */
export function validateFieldbusAddReadback(original: Buffer, actual: Buffer, slot: number, keySet?: FieldbusKeySet): void {
	const fail = (m: string): never => {
		throw new FieldbusSaveError(`Fieldbus post-check failed (${m}); nothing was written`);
	};
	const text = actual.toString("latin1");
	if (readConfigHash(text) !== computeConfigHash(text)) {
		fail("ConfigHash");
	}
	const before = parseRev(original.toString("utf8"));
	const after = parseRev(actual.toString("utf8"));
	const isNew = (e: { key: string; index?: number }) => e.key.startsWith("FB.") && e.index === slot;
	const kept = after.config.filter((e) => !isNew(e));
	if (kept.length !== before.config.length) {
		fail("line count");
	}
	kept.forEach((b, i) => {
		const a = before.config[i];
		const hw = a.key === "HARDWARE" && a.index === undefined;
		if (a.key !== b.key || a.index !== b.index || (!hw && a.value !== b.value)) {
			fail(`line ${a.line} differs`);
		}
	});
	const card = readFieldbusCards(after).find((c) => c.slot === slot);
	if (!card || card.hardwareCode !== HARDWARE_FIELDBUS) {
		fail(`slot ${slot} does not read back as a fieldbus card`);
		return;
	}
	const specs = fieldbusSpecs(keySet ?? card.keySet);
	if (card.keys.length !== specs.length || specs.some((sp, i) => card.keys[i].key !== sp.key || fieldbusRaw(card, sp.key) !== sp.default)) {
		fail("the default block does not read back");
	}
}

/**
 * Same protocol as `saveFieldbus` (stale check -> plan -> confirm -> stale check -> backup -> stale check -> atomic
 * write by the caller's IO -> readback). The caller serializes saves. Returns the new cards; `undefined` when the
 * confirmation is declined. Rejects with `FieldbusSaveError` (occupied slot, stale file, bad post-check).
 */
export async function saveFieldbusAddCard(original: Buffer, slot: number, io: FieldbusSaveIO, options: FieldbusSaveOptions = {}): Promise<FieldbusCard[] | undefined> {
	const check = () => {
		const now = io.read();
		if (!now.equals(original)) {
			throw new FieldbusSaveError("Fieldbus file changed on disk; nothing was written. Reopen the editor.");
		}
		if (options.expectedConfigHash !== undefined && readConfigHash(now.toString("latin1")) !== options.expectedConfigHash) {
			throw new FieldbusSaveError("ConfigHash differs from the expected value; nothing was written.");
		}
	};
	check();
	const plan = planAddFieldbusCard(original.toString("latin1"), slot);
	if (!(await io.confirm())) {
		return undefined;
	}
	check();
	io.backup();
	check();
	io.write(plan.bytes);
	const actual = io.read();
	try {
		if (!actual.equals(plan.bytes)) {
			throw new Error("differs");
		}
		validateFieldbusAddReadback(original, actual, slot, plan.keySet);
	} catch {
		throw new FieldbusSaveError("Fieldbus post-check failed after writing; restore the backup before continuing.");
	}
	return plan.cards;
}
