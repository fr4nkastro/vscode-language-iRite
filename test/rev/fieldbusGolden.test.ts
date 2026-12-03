import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { fieldbusRaw, fieldbusSpecs, readFieldbusCards } from "../../src/rev/fieldbus";
import { applyFieldbusValues, atomicFieldbusWrite, planFieldbusSave, saveFieldbus } from "../../src/rev/fieldbusSave";
import { parseRev } from "../../src/rev";

/** Real `.rev` files with a fieldbus card (read-only; copies go to the OS temp dir). Skipped unless FIELDBUS_REV_DIR is set. */
const DIR = process.env.FIELDBUS_REV_DIR;

function findRevs(dir: string): string[] {
	const out: string[] = [];
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (e.name !== ".git" && e.name !== "backups" && e.name !== "node_modules") out.push(...findRevs(p));
		} else if (e.name.endsWith(".rev")) {
			out.push(p);
		}
	}
	return out;
}

let cache: Array<{ file: string; bytes: Buffer }> | undefined;
const withCards = (): Array<{ file: string; bytes: Buffer }> =>
	(cache ??= findRevs(DIR!).map((file) => ({ file, bytes: fs.readFileSync(file) }))
		.filter(({ bytes }) => readFieldbusCards(parseRev(bytes.toString("utf8"))).length > 0));

describe.skipIf(!DIR)("fieldbus golden (real .rev files)", { timeout: 60000 }, () => {
	it("finds at least one file with a fieldbus card and reads every slot", () => {
		const files = withCards();
		expect(files.length).toBeGreaterThan(0);
		for (const { bytes } of files) {
			const cards = readFieldbusCards(parseRev(bytes.toString("utf8")));
			for (const card of cards) {
				expect(card.slot).toBeGreaterThanOrEqual(1);
				expect(card.slot).toBeLessThanOrEqual(6);
				expect(card.keys.length).toBe(card.keySet === "v308" ? 5 : 42);
				expect(card.hardwareCode).toBe(8);
			}
		}
	});

	it("round trip without edits is byte-identical", () => {
		for (const { bytes } of withCards()) {
			const text = bytes.toString("latin1");
			for (const card of readFieldbusCards(parseRev(bytes.toString("utf8")))) {
				// every editable key restated with its own value: nothing to write
				const same = fieldbusSpecs(card.keySet).filter(({ editable }) => editable).map(({ key }) => ({ slot: card.slot, key, value: fieldbusRaw(card, key)! }));
				expect(same.length).toBeGreaterThan(0);
				expect(planFieldbusSave(bytes, same)).toBeUndefined();
				expect(applyFieldbusValues(text, [])).toBe(text);
			}
		}
	});

	it("one edit changes only that line and ConfigHash, and reads back", () => {
		for (const { bytes } of withCards()) {
			const text = bytes.toString("latin1");
			const card = readFieldbusCards(parseRev(bytes.toString("utf8")))[0];
			const was = fieldbusRaw(card, "FB.BYTESWAP")!;
			const now = was === "WORD" ? "BYTE" : "WORD";
			const plan = planFieldbusSave(bytes, [{ slot: card.slot, key: "FB.BYTESWAP", value: now }])!;
			const out = plan.bytes.toString("latin1");
			const a = text.split("\n");
			const b = out.split("\n");
			expect(b).toHaveLength(a.length);
			const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
			expect(diff).toHaveLength(2);
			expect(diff[0][0]).toContain("<ConfigHash");
			expect(diff[1][0]).toBe(`FB.BYTESWAP#${card.slot}=${was}${diff[1][0].endsWith("\r") ? "\r" : ""}`);
			expect(diff[1][1]).toBe(`FB.BYTESWAP#${card.slot}=${now}${diff[1][0].endsWith("\r") ? "\r" : ""}`);
			expect(readConfigHash(out)).toBe(computeConfigHash(out));
			const back = readFieldbusCards(parseRev(plan.bytes.toString("utf8")));
			expect(fieldbusRaw(back.find(({ slot }) => slot === card.slot)!, "FB.BYTESWAP")).toBe(now);
		}
	});

	it("saves a COPY in the OS temp dir through the real workflow", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fieldbus-golden-"));
		try {
			const { file, bytes } = withCards()[0];
			const copy = path.join(tmp, "copy.rev");
			fs.copyFileSync(file, copy);
			const card = readFieldbusCards(parseRev(bytes.toString("utf8")))[0];
			const edits = [{ slot: card.slot, key: "FB.BYTESWAP", value: fieldbusRaw(card, "FB.BYTESWAP") === "WORD" ? "BYTE" : "WORD" }];
			await saveFieldbus(bytes, edits, {
				read: () => fs.readFileSync(copy),
				confirm: async () => true,
				backup: () => fs.copyFileSync(copy, `${copy}.bak`),
				write: (b) => atomicFieldbusWrite(copy, `${copy}.tmp`, b, { writeTemp: (p, d) => fs.writeFileSync(p, d), rename: (f, t) => fs.renameSync(f, t) }),
			});
			expect(fs.readFileSync(`${copy}.bak`).equals(bytes)).toBe(true);
			expect(fs.readFileSync(copy).equals(bytes)).toBe(false);
			expect(fs.readFileSync(file).equals(bytes)).toBe(true); // original untouched
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
