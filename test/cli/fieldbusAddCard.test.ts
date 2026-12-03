import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { runCli, USAGE } from "../../src/cli/revCli";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { readFieldbusCards } from "../../src/rev/fieldbus";
import { parseRev } from "../../src/rev";
import { revFixture, v310Lines } from "../rev/fieldbusFixtures";

const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const NONE = () => revFixture({ assembly: "rev1280.v310.dll", hardware: "0,0,0,0,0,0", fb: [], after: ["EDP.ALIAS#1=Port1", "IQUBE.UPDATE#1=30HZ", "STRM.STREAM#1=1"] });

function temp(text = NONE()) {
	const dir = mkdtempSync(join(tmpdir(), "rev-cli-fbadd-"));
	dirs.push(dir);
	const file = join(dir, "main.rev");
	writeFileSync(file, Buffer.from(text, "latin1"));
	const run = (args: string[]) => {
		const r = runCli(args, nodeIo());
		return { code: r.code, body: JSON.parse(r.stdout) as Record<string, any>, stderr: r.stderr };
	};
	return { dir, file, run, bytes: () => readFileSync(file), files: () => readdirSync(dir).sort() };
}

describe("cli: fieldbus add-card", () => {
	it("dry-run (default) reports the plan and leaves the file byte-identical", () => {
		const t = temp();
		const before = t.bytes();
		const r = t.run(["fieldbus", "add-card", t.file, "--slot", "2"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toBe("");
		expect(r.body).toMatchObject({ ok: true, command: "fieldbus add-card", file: t.file, dryRun: true, fileHash: sha(before) });
		expect(r.body.changes).toEqual([
			{ op: "setHardware", slot: 2, from: 0, to: 8 },
			{ op: "addCard", slot: 2, keySet: "v310", keys: 42 },
		]);
		expect(r.body.backup).toBeUndefined();
		expect(r.body.warnings.join("\n")).toContain("UNVERIFIED");
		expect(t.bytes().equals(before)).toBe(true);
		expect(t.files()).toEqual(["main.rev"]);
	});

	it("--write backs up, adds the block and reads back as a card with defaults", () => {
		const t = temp();
		const before = t.bytes();
		const r = t.run(["fieldbus", "add-card", t.file, "--slot", "2", "--write", "--expect-hash", sha(before)]);
		expect(r.code).toBe(0);
		expect(r.body).toMatchObject({ ok: true, dryRun: false, fileHash: sha(before), backup: join(t.dir, "main.rev.bak") });
		const after = t.bytes();
		expect(r.body.newHash).toBe(sha(after));
		expect(readFileSync(join(t.dir, "main.rev.bak")).equals(before)).toBe(true);
		const text = after.toString("latin1");
		expect(readConfigHash(text)).toBe(computeConfigHash(text));
		const cards = readFieldbusCards(parseRev(after.toString("utf8")));
		expect(cards.map((c) => [c.slot, c.keySet, c.hardwareCode, c.keys.length])).toEqual([[2, "v310", 8, 42]]);
		expect(text).toContain("HARDWARE=0,8,0,0,0,0");
		expect(t.files()).toEqual(["main.rev", "main.rev.bak"]);
		// the card is now an existing one: adding to the same slot is refused (exit 3)
		const again = t.run(["fieldbus", "add-card", t.file, "--slot", "2", "--write"]);
		expect(again.code).toBe(3);
	});

	it("an occupied slot exits 3 with an explanation and writes nothing (also with --write)", () => {
		const t = temp(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }));
		const before = t.bytes();
		for (const extra of [[], ["--write"]]) {
			const r = t.run(["fieldbus", "add-card", t.file, "--slot", "3", ...extra]);
			expect(r.code).toBe(3);
			expect(r.body).toMatchObject({ ok: false, command: "fieldbus add-card", fileHash: sha(before) });
			expect(r.body.error).toMatch(/Slot 3 is not free: HARDWARE holds code 8/);
		}
		expect(t.bytes().equals(before)).toBe(true);
		expect(t.files()).toEqual(["main.rev"]);
	});

	it("a stale --expect-hash exits 4 (dry-run and --write), nothing written", () => {
		const t = temp();
		const before = t.bytes();
		for (const extra of [[], ["--write"]]) {
			const r = t.run(["fieldbus", "add-card", t.file, "--slot", "2", ...extra, "--expect-hash", "0".repeat(64)]);
			expect(r.code).toBe(4);
			expect(r.body.error).toContain("Stale file");
		}
		expect(t.bytes().equals(before)).toBe(true);
		expect(t.files()).toEqual(["main.rev"]);
	});

	it("unreadable file exits 1; usage errors exit 2", () => {
		const t = temp();
		expect(t.run(["fieldbus", "add-card", join(t.dir, "nope.rev"), "--slot", "1"]).code).toBe(1);
		const msg = (args: string[]) => {
			const r = t.run(["fieldbus", "add-card", ...args]);
			return [r.code, r.body.error];
		};
		expect(msg([])).toEqual([2, "Missing <file.rev>"]);
		expect(msg([t.file])).toEqual([2, "Missing --slot <n>"]);
		expect(msg([t.file, "--slot", "7"])).toEqual([2, '--slot must be an integer from 1 to 6, got "7"']);
		expect(msg([t.file, "--slot", "1", "--write", "--dry-run"])).toEqual([2, "--write and --dry-run cannot be used together"]);
		expect(msg([t.file, "--slot", "1", "--force"])).toEqual([2, "Unknown option --force"]);
		expect(msg([t.file, "--slot", "1", "extra"])).toEqual([2, 'Unexpected argument "extra"']);
	});

	it("USAGE documents it", () => {
		expect(USAGE).toContain("fieldbus add-card <rev> --slot n");
		expect(USAGE).toContain("fieldbus add-card");
	});

	it("fieldbus set still behaves the same (existing card, dry-run diff unchanged)", () => {
		const t = temp(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }));
		const r = t.run(["fieldbus", "set", t.file, "--slot", "3", "FB.BYTESWAP=WORD"]);
		expect(r.code).toBe(0);
		expect(r.body.changes).toEqual([{ op: "setKey", slot: 3, key: "FB.BYTESWAP", from: "BYTE", to: "WORD" }]);
		const miss = t.run(["fieldbus", "set", t.file, "--slot", "2", "FB.BYTESWAP=NONE"]);
		expect([miss.code, miss.body.error]).toEqual([3, "Slot 2 has no fieldbus card configuration; adding cards is not supported"]);
	});
});
