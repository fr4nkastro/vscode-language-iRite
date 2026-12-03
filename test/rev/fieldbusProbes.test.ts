import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { runCli } from "../../src/cli/revCli";
import { parseRev } from "../../src/rev";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { fieldbusRaw, readFieldbusCards } from "../../src/rev/fieldbus";
import { V308_LINES, revFixture, v310Lines } from "./fieldbusFixtures";

/** Durable probes of the independent verifier (T6b): saves through the real rev-cli write path on temp copies. */
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

function temp(bytes: Buffer) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fb-probe-"));
	dirs.push(dir);
	const file = path.join(dir, "main.rev");
	fs.writeFileSync(file, bytes);
	const set = (slot: number, pairs: string[], extra: string[] = []) => {
		const r = runCli(["fieldbus", "set", file, "--slot", String(slot), ...pairs, "--write", ...extra], nodeIo());
		return { code: r.code, body: JSON.parse(r.stdout) as Record<string, any> };
	};
	return { dir, file, set, bytes: () => fs.readFileSync(file) };
}
const changedLines = (a: Buffer, b: Buffer): string[][] => {
	const x = a.toString("latin1").split("\n");
	const y = b.toString("latin1").split("\n");
	expect(y).toHaveLength(x.length);
	return x.map((l, i) => [l, y[i]]).filter(([p, q]) => p !== q);
};
const keysOf = (rows: string[][]): string[] => rows.map(([l]) => (l.includes("<ConfigHash") ? "ConfigHash" : l.split("=")[0]));

describe("fieldbus save probes (synthetic)", () => {
	it("a swap edit changes only FB.BYTESWAP#<slot> and ConfigHash", () => {
		const before = Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }), "latin1");
		const t = temp(before);
		expect(t.set(3, ["FB.BYTESWAP=BOTH"]).code).toBe(0);
		expect(keysOf(changedLines(before, t.bytes()))).toEqual(["ConfigHash", "FB.BYTESWAP#3"]);
		const text = t.bytes().toString("latin1");
		expect(readConfigHash(text)).toBe(computeConfigHash(text));
	});

	it("v308 FB.SIZE=6 is stored as 8 with a normalization warning", () => {
		const before = Buffer.from(revFixture({ fb: V308_LINES }), "latin1");
		const t = temp(before);
		const r = t.set(3, ["FB.SIZE=6"]);
		expect(r.code).toBe(0);
		expect(r.body.changes).toEqual([{ op: "setKey", slot: 3, key: "FB.SIZE", from: "0", to: "8" }]);
		expect(r.body.warnings.join("\n")).toContain("adjusted to 8");
		expect(keysOf(changedLines(before, t.bytes()))).toEqual(["ConfigHash", "FB.SIZE#3"]);
		expect(t.bytes().toString("latin1")).toContain("FB.SIZE#3=8\r\n");
	});

	it("rejected edits leave the file byte-identical: HARDWARE, slot without a card, wrong expected hash", () => {
		const before = Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }), "latin1");
		const t = temp(before);
		expect(t.set(3, ["HARDWARE=1,1,1,1,1,1"]).code).toBe(3);
		expect(t.set(2, ["FB.BYTESWAP=NONE"]).code).toBe(3);
		expect(t.set(3, ["FB.BYTESWAP=WORD"], ["--expect-hash", sha(Buffer.from("other"))]).code).toBe(4);
		expect(t.bytes().equals(before)).toBe(true);
		expect(fs.readdirSync(t.dir)).toEqual(["main.rev"]);
	});

	it('a v310 name A<&>"\' is written escaped, reads back verbatim and keeps a valid hash', () => {
		const before = Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }), "latin1");
		const t = temp(before);
		const name = `A<&>"'`;
		expect(t.set(3, [`FB.INPUT.NAME=${name}`]).code).toBe(0);
		const text = t.bytes().toString("latin1");
		expect(text).toContain("FB.INPUT.NAME#3=A&lt;&amp;&gt;\"'\r\n");
		expect(readConfigHash(text)).toBe(computeConfigHash(text));
		expect(fieldbusRaw(readFieldbusCards(parseRev(t.bytes().toString("utf8")))[0], "FB.INPUT.NAME")).toBe(name);
	});

	it("a newline in a value is rejected (exit 3) and nothing is written", () => {
		const before = Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }), "latin1");
		const t = temp(before);
		for (const v of ["a\nb", "a\rb"]) {
			const r = t.set(3, [`FB.INPUT.NAME=${v}`]);
			expect([r.code, r.body.error]).toEqual([3, "FB.INPUT.NAME#3: value must be a single line"]);
		}
		expect(t.bytes().equals(before)).toBe(true);
	});
});

/** Real files (read-only source; copies in the OS temp dir). Skipped unless FIELDBUS_REV_DIR is set. */
const DIR = process.env.FIELDBUS_REV_DIR;
function findRevs(dir: string): string[] {
	const out: string[] = [];
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (![".git", "backups", "node_modules"].includes(e.name)) out.push(...findRevs(p));
		} else if (e.name.endsWith(".rev")) out.push(p);
	}
	return out;
}

describe.skipIf(!DIR)("fieldbus save probes (real .rev)", { timeout: 60000 }, () => {
	const real = () =>
		findRevs(DIR!).map((f) => fs.readFileSync(f)).filter((b) => readFieldbusCards(parseRev(b.toString("utf8"))).length > 0);

	it("card JSON lists every slot and a swap edit on a copy changes only the BYTESWAP line and ConfigHash", () => {
		const files = real();
		expect(files.length).toBeGreaterThan(0);
		for (const before of files) {
			const t = temp(before);
			const card = readFieldbusCards(parseRev(before.toString("utf8")))[0];
			const card1 = JSON.parse(runCli(["fieldbus", "card", t.file], nodeIo()).stdout);
			expect(card1.cards.length).toBeGreaterThan(0);
			expect(card1.cards[0].keys).toHaveLength(card.keySet === "v308" ? 5 : 42);
			const cur = fieldbusRaw(card, "FB.BYTESWAP");
			const next = cur === "WORD" ? "BYTE" : "WORD";
			expect(t.set(card.slot, [`FB.BYTESWAP=${next}`]).code).toBe(0);
			expect(keysOf(changedLines(before, t.bytes()))).toEqual(["ConfigHash", `FB.BYTESWAP#${card.slot}`]);
			const text = t.bytes().toString("latin1");
			expect(readConfigHash(text)).toBe(computeConfigHash(text));
		}
	});
});
