/**
 * Save workflow for the fieldbus card config (T4 / S1). Pure with injected IO, same protocol as the database
 * schema editor (`src/dbschema/workflow.ts`): stale check -> confirm -> backup -> atomic write -> readback.
 *
 * Only the VALUES of existing `FB.*#<slot>` lines change; every other byte survives. No card is added or removed
 * and `HARDWARE` is never edited. `ConfigHash` is recomputed with `./configHash`.
 * Unverified in Revolution / on a 1280 until checked manually.
 */
import { atomicDbWrite } from "../dbschema/workflow";
import { computeConfigHash, readConfigHash, rewriteConfigHash } from "./configHash";
import { checkFieldbusEdits, readFieldbusCards } from "./fieldbus";
import type { CheckedFieldbusEdit, FieldbusCard, FieldbusEdit } from "./fieldbus";
import { parseRev } from "./index";

/** The atomic temp-write + rename already used by the DB editor (generic despite the name). */
export const atomicFieldbusWrite = atomicDbWrite;

export class FieldbusSaveError extends Error {}

export interface FieldbusSavePlan {
	bytes: Buffer;
	/** Edits that changed a line (normalized values). */
	changes: CheckedFieldbusEdit[];
	warnings: string[];
	cards: FieldbusCard[];
	hashChanged: boolean;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Text values are written as UTF-8 bytes in the byte-per-char string. */
const toBytes = (s: string): string => Buffer.from(esc(s), "utf8").toString("latin1");

function cardsOf(bytes: Buffer): FieldbusCard[] {
	return readFieldbusCards(parseRev(bytes.toString("utf8")));
}

/**
 * Patches the values of the given (already checked) edits on the latin1 text. Throws when a line is missing or
 * ambiguous. Unchanged edits leave their line byte-identical.
 */
export function applyFieldbusValues(text: string, edits: readonly CheckedFieldbusEdit[]): string {
	const configs = [...text.matchAll(/<Config>([\s\S]*?)<\/Config>/g)];
	if (configs.length !== 1) {
		throw new FieldbusSaveError("Ambiguous Config boundary");
	}
	const body = configs[0][1];
	const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	for (const e of edits) {
		if (e.unchanged) {
			continue;
		}
		const prefix = `${e.key}#${e.slot}=`;
		const at = lines.reduce<number[]>((acc, l, i) => (l.startsWith(prefix) ? [...acc, i] : acc), []);
		if (at.length !== 1) {
			throw new FieldbusSaveError(`${prefix.slice(0, -1)}: ${at.length === 0 ? "line not found" : "ambiguous (duplicate lines)"}`);
		}
		const l = lines[at[0]];
		const eol = /\r?\n$/.exec(l)?.[0] ?? "";
		lines[at[0]] = prefix + toBytes(e.value) + eol;
	}
	const start = configs[0].index! + "<Config>".length;
	return text.slice(0, start) + lines.join("") + text.slice(start + body.length);
}

/**
 * Plans the in-memory update. Returns `undefined` when nothing changes. Throws `FieldbusSaveError` on invalid
 * edits (all messages joined) or a failed post-check; callers must back up before writing `plan.bytes`.
 */
export function planFieldbusSave(original: Buffer, edits: readonly FieldbusEdit[]): FieldbusSavePlan | undefined {
	const cards = cardsOf(original);
	const checked: CheckedFieldbusEdit[] = [];
	const warnings: string[] = [];
	for (const slot of new Set(edits.map(e => e.slot))) {
		const card = cards.find(c => c.slot === slot);
		if (!card) {
			throw new FieldbusSaveError(`Slot ${slot} has no fieldbus card configuration; adding cards is not supported`);
		}
		const r = checkFieldbusEdits(card, edits.filter(e => e.slot === slot));
		if (r.errors.length) {
			throw new FieldbusSaveError(r.errors.join("; "));
		}
		checked.push(...r.edits);
		warnings.push(...r.warnings);
	}
	const changes = checked.filter(e => !e.unchanged);
	if (changes.length === 0) {
		return undefined;
	}
	const text = original.toString("latin1");
	if (readConfigHash(text) === undefined) {
		throw new FieldbusSaveError("Missing ConfigHash");
	}
	const patched = applyFieldbusValues(text, changes);
	const output = rewriteConfigHash(patched);
	if (readConfigHash(output) !== computeConfigHash(output)) {
		throw new FieldbusSaveError("ConfigHash post-check failed");
	}
	const bytes = Buffer.from(output, "latin1");
	validateFieldbusReadback(original, bytes, changes);
	return { bytes, changes, warnings, cards: cardsOf(bytes), hashChanged: output !== patched };
}

/**
 * Readback: the stored hash matches the content, every change reads back as intended, and nothing else differs
 * (same config entries apart from the changed lines, same slots).
 */
export function validateFieldbusReadback(original: Buffer, actual: Buffer, changes: readonly CheckedFieldbusEdit[]): void {
	const fail = (m: string): never => {
		throw new FieldbusSaveError(`Fieldbus post-check failed (${m}); nothing was written`);
	};
	const text = actual.toString("latin1");
	if (readConfigHash(text) !== computeConfigHash(text)) {
		fail("ConfigHash");
	}
	const before = parseRev(original.toString("utf8"));
	const after = parseRev(actual.toString("utf8"));
	if (before.config.length !== after.config.length) {
		fail("line count");
	}
	const changed = new Set(changes.map(c => `${c.key}#${c.slot}`));
	for (let i = 0; i < before.config.length; i++) {
		const a = before.config[i];
		const b = after.config[i];
		const id = `${a.key}#${a.index}`;
		if (a.key !== b.key || a.index !== b.index) {
			fail(`line ${a.line} key`);
		}
		const want = changed.has(id) ? changes.find(c => `${c.key}#${c.slot}` === id)!.value : a.value;
		if (b.value !== want) {
			fail(`${id} value`);
		}
	}
}

export interface FieldbusSaveIO {
	read(): Buffer;
	confirm(): Promise<boolean>;
	backup(): void;
	write(bytes: Buffer): void;
	noChanges?(): void;
}

export interface FieldbusSaveOptions {
	/** Stored `ConfigHash` header value the caller based its edits on; a different current value refuses the save. */
	expectedConfigHash?: string;
}

/** The caller serializes saves and prevents edits while confirmation is pending. Returns the new cards. */
export async function saveFieldbus(original: Buffer, edits: readonly FieldbusEdit[], io: FieldbusSaveIO, options: FieldbusSaveOptions = {}): Promise<FieldbusCard[] | undefined> {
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
	const plan = planFieldbusSave(original, edits);
	if (!plan) {
		io.noChanges?.();
		return undefined;
	}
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
		validateFieldbusReadback(original, actual, plan.changes);
	} catch {
		throw new FieldbusSaveError("Fieldbus post-check failed after writing; restore the backup before continuing.");
	}
	return plan.cards;
}
