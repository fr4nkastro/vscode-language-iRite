import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { runCli, runCliAsync, USAGE } from "../../src/cli/revCli";
import type { ReadOptions } from "../../src/modbus/client";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { V308_LINES, revFixture, v310Lines } from "../rev/fieldbusFixtures";

const FB = join(__dirname, "../fixtures/fieldbus");
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const V310 = () => revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) });

/** A temp dir with `main.rev` built from the synthetic fixture (BOM, CRLF, valid ConfigHash). */
function temp(text = V310()) {
	const dir = mkdtempSync(join(tmpdir(), "rev-cli-fb-"));
	dirs.push(dir);
	const file = join(dir, "main.rev");
	writeFileSync(file, Buffer.from(text, "latin1"));
	const run = (args: string[]) => {
		const r = runCli(args, nodeIo());
		return { code: r.code, body: JSON.parse(r.stdout) as Record<string, any>, stderr: r.stderr };
	};
	return { dir, file, run, bytes: () => readFileSync(file), files: () => readdirSync(dir).sort() };
}

describe("cli: fieldbus card", () => {
	it("prints every slot with keys verbatim, typed settings and the mapped config", () => {
		const t = temp();
		const r = t.run(["fieldbus", "card", t.file]);
		expect(r.code).toBe(0);
		expect(r.body).toMatchObject({ ok: true, command: "fieldbus card", file: t.file, fileHash: sha(t.bytes()), configHash: readConfigHash(t.bytes().toString("latin1")) });
		expect(r.body.cards).toHaveLength(1);
		const c = r.body.cards[0];
		expect(c).toMatchObject({ slot: 3, hardwareCode: 8, keySet: "v310", keySetSource: "keys" });
		expect(c.keys).toHaveLength(42);
		expect(c.keys.find((x: any) => x.key === "FB.PROFIBUS.SERIALNUMBER").value).toBe(" ");
		expect(c.keys.find((x: any) => x.key === "FB.PRODUCTNAME").value).toBe("Card & <x>");
		expect(c.editableKeys).toContain("FB.BYTESWAP");
		expect(c.editableKeys).not.toContain("FB.PRODUCTNAME");
		expect(c.settings).toMatchObject({ keySet: "v310", dataFormat: "IRITE", byteSwap: "BYTE", input: { type: "INT32", size: 12 } });
		expect(c.config).toEqual({ swap: "Byte", inputType: "int32", outputType: "int32" });
		expect(c.messages.map((m: { text: string }) => m.text).join("\n")).toMatch(/unconfirmed/i);
		expect(c.sizeInterpretations.length).toBeGreaterThan(0);
	});

	it("--slot selects one card; a slot without a card exits 1; v308 cards are typed too", () => {
		const t = temp(revFixture({ fb: V308_LINES }));
		expect(t.run(["fieldbus", "card", t.file, "--slot", "3"]).body.cards[0]).toMatchObject({ slot: 3, keySet: "v308", settings: { sizeBytes: 0 } });
		const miss = t.run(["fieldbus", "card", t.file, "--slot", "2"]);
		expect([miss.code, miss.body.error]).toEqual([1, "No fieldbus card configuration in slot 2"]);
		const bad = t.run(["fieldbus", "card", t.file, "--slot", "9"]);
		expect([bad.code, bad.body.error]).toEqual([2, '--slot must be an integer from 1 to 6, got "9"']);
		expect(t.run(["fieldbus", "card", join(t.dir, "nope.rev")]).code).toBe(1);
	});
});

describe("cli: fieldbus set", () => {
	it("dry-run (default) plans the change with warnings and leaves the file byte-identical", () => {
		const t = temp();
		const before = t.bytes();
		const r = t.run(["fieldbus", "set", t.file, "--slot", "3", "FB.BYTESWAP=WORD", "FB.INPUT.SIZE=40"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toBe("");
		expect(r.body).toMatchObject({ ok: true, command: "fieldbus set", file: t.file, dryRun: true, fileHash: sha(before) });
		expect(r.body.backup).toBeUndefined();
		expect(r.body.changes).toEqual([
			{ op: "setKey", slot: 3, key: "FB.BYTESWAP", from: "BYTE", to: "WORD" },
			{ op: "setKey", slot: 3, key: "FB.INPUT.SIZE", from: "12", to: "32" },
		]);
		expect(r.body.warnings.join("\n")).toContain('FB.INPUT.SIZE#3: size "40" for INT32 adjusted to 32');
		expect(t.bytes().equals(before)).toBe(true);
		expect(t.files()).toEqual(["main.rev"]);
	});

	it("--write backs up, changes only the edited lines and ConfigHash, and reads back", () => {
		const t = temp();
		const before = t.bytes();
		const r = t.run(["fieldbus", "set", t.file, "--slot", "3", "FB.BYTESWAP=WORD", "--write", "--expect-hash", sha(before)]);
		expect(r.code).toBe(0);
		expect(r.body).toMatchObject({ ok: true, dryRun: false, fileHash: sha(before), backup: join(t.dir, "main.rev.bak") });
		const after = t.bytes();
		expect(r.body.newHash).toBe(sha(after));
		expect(readFileSync(join(t.dir, "main.rev.bak")).equals(before)).toBe(true);
		const a = before.toString("latin1").split("\n");
		const b = after.toString("latin1").split("\n");
		const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
		expect(diff).toHaveLength(2);
		expect(diff[0][0]).toContain("<ConfigHash");
		expect(diff[1]).toEqual(["FB.BYTESWAP#3=BYTE\r", "FB.BYTESWAP#3=WORD\r"]);
		expect(readConfigHash(after.toString("latin1"))).toBe(computeConfigHash(after.toString("latin1")));
		expect(r.body.warnings.join("\n")).toContain("UNVERIFIED");
		expect(t.files()).toEqual(["main.rev", "main.rev.bak"]);
	});

	it("a stale --expect-hash exits 4 and writes nothing, also with --write", () => {
		const t = temp();
		const before = t.bytes();
		for (const extra of [[], ["--write"]]) {
			const r = t.run(["fieldbus", "set", t.file, "--slot", "3", "FB.BYTESWAP=WORD", ...extra, "--expect-hash", "0".repeat(64)]);
			expect(r.code).toBe(4);
			expect(r.body).toMatchObject({ ok: false, command: "fieldbus set", fileHash: sha(before) });
			expect(r.body.error).toContain("Stale file");
		}
		expect(t.bytes().equals(before)).toBe(true);
		expect(t.files()).toEqual(["main.rev"]);
	});

	it("validation errors exit 3 and leave the file untouched (even with --write)", () => {
		const t = temp();
		const before = t.bytes();
		const cases: Array<[string[], string]> = [
			[["--slot", "3", "FB.BYTESWAP=SIDEWAYS"], 'FB.BYTESWAP#3: "SIDEWAYS" is not one of NONE, WORD, BYTE, BOTH'],
			[["--slot", "3", "FB.PRODUCTNAME=x"], "FB.PRODUCTNAME#3: read-only (reported by the card), never edited"],
			[["--slot", "3", "HARDWARE=1,1,1,1,1,1"], "HARDWARE#3: not a v310 fieldbus key"],
			[["--slot", "2", "FB.BYTESWAP=NONE"], "Slot 2 has no fieldbus card configuration; adding cards is not supported"],
			[["--slot", "3", "FB.INPUT.NAME=a\nb"], "FB.INPUT.NAME#3: value must be a single line"],
		];
		for (const [args, error] of cases) {
			const r = t.run(["fieldbus", "set", t.file, ...args, "--write"]);
			expect([r.code, r.body.error]).toEqual([3, error]);
			expect(t.bytes().equals(before)).toBe(true);
		}
		expect(t.files()).toEqual(["main.rev"]);
	});

	it("usage errors exit 2", () => {
		const t = temp();
		const before = t.bytes();
		const msg = (args: string[]) => {
			const r = t.run(["fieldbus", "set", ...args]);
			return [r.code, r.body.error];
		};
		expect(msg([t.file, "FB.BYTESWAP=NONE"])).toEqual([2, "Missing --slot <n>"]);
		expect(msg([t.file, "--slot", "3"])).toEqual([2, "fieldbus set needs at least one KEY=VALUE"]);
		expect(msg([t.file, "--slot", "3", "BYTESWAP"])).toEqual([2, 'Expected KEY=VALUE, got "BYTESWAP"']);
		expect(msg([t.file, "--slot", "7", "A=1"])).toEqual([2, '--slot must be an integer from 1 to 6, got "7"']);
		expect(msg([t.file, "--slot", "3", "A=1", "--write", "--dry-run"])).toEqual([2, "--write and --dry-run cannot be used together"]);
		expect(msg([t.file, "--slot", "3", "A=1", "--force"])).toEqual([2, "Unknown option --force"]);
		expect(t.bytes().equals(before)).toBe(true);
	});
});

describe("cli: --rev card config seam", () => {
	const io = nodeIo();
	const parse = (r: { stdout: string }) => JSON.parse(r.stdout);

	it("fieldbus map takes swap and types from the .rev; manual options win", () => {
		const t = temp();
		const b = parse(runCli(["fieldbus", "map", FB, "--rev", t.file], io));
		expect(b.config).toEqual({ swap: "Byte", inputType: "int32", outputType: "int32" });
		expect(b.ports[0].swap).toBe("Byte");
		expect(b.cardSource).toMatchObject({ rev: t.file, slot: 3 });
		const m = parse(runCli(["fieldbus", "map", FB, "--rev", t.file, "--slot", "3", "--swap", "Word"], io));
		expect(m.config).toEqual({ swap: "Word", inputType: "int32", outputType: "int32" });
		expect(m.ports[0].swap).toBe("Word");
		expect(parse(runCli(["fieldbus", "map", FB], io)).cardSource).toBeUndefined();
	});

	it("--rev errors: unreadable or slot without a card exits 1, --slot alone exits 2", () => {
		const t = temp();
		const r1 = runCli(["fieldbus", "map", FB, "--rev", join(t.dir, "nope.rev")], io);
		expect([r1.code, parse(r1).error]).toEqual([1, `Cannot read ${join(t.dir, "nope.rev")}`]);
		const r2 = runCli(["fieldbus", "map", FB, "--rev", t.file, "--slot", "1"], io);
		expect([r2.code, parse(r2).error]).toEqual([1, `${t.file} has no fieldbus card in slot 1 (slots with a card: 3)`]);
		const r3 = runCli(["fieldbus", "map", FB, "--slot", "1"], io);
		expect([r3.code, parse(r3).error]).toEqual([2, "--slot needs --rev <file.rev>"]);
	});

	it("modbus read --map decodes with the card swap; --swap wins; --rev without --map is a usage error", async () => {
		const t = temp();
		const seen: ReadOptions[] = [];
		const read = async (o: ReadOptions) => (seen.push(o), { ok: true as const, registers: [0, 7, 1, 0] });
		const a = parse(await runCliAsync(["modbus", "read", "--host", "h", "--map", FB, "--rev", t.file], io, { modbusRead: read }));
		expect(a).toMatchObject({ ok: true, swap: "Byte" });
		const b = parse(await runCliAsync(["modbus", "read", "--host", "h", "--map", FB, "--rev", t.file, "--swap", "None"], io, { modbusRead: read }));
		expect(b.swap).toBe("None");
		const c = await runCliAsync(["modbus", "read", "--host", "h", "--address", "1", "--count", "1", "--rev", t.file], io, { modbusRead: read });
		expect([c.code, parse(c).error]).toEqual([2, "--rev and --slot only apply together with --map"]);
		expect(seen).toHaveLength(2);
	});
});

describe("cli: existing write commands and help are unchanged", () => {
	it("db set-field dry-run still plans the same change on the same file", () => {
		const dir = mkdtempSync(join(tmpdir(), "rev-cli-fb-db-"));
		dirs.push(dir);
		const file = join(dir, "main.rev");
		copyFileSync(join(__dirname, "../fixtures/rev/db.rev"), file);
		const before = readFileSync(file);
		const r = runCli(["db", "set-field", file, "Inbound", "Id", "name=Ident"], nodeIo());
		expect(r.code).toBe(0);
		expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, command: "db set-field", dryRun: true, fileHash: sha(before), changes: [{ op: "setField", table: "Inbound", field: "Id" }] });
		expect(readFileSync(file).equals(before)).toBe(true);
	});

	it("USAGE documents the new commands and options", () => {
		expect(USAGE).toContain("fieldbus card <rev> [--slot n]");
		expect(USAGE).toContain("fieldbus set <rev> --slot n KEY=VALUE...");
		expect(USAGE).toContain("[--rev <rev> [--slot n]]");
		expect(runCli(["--help"], nodeIo()).stdout).toBe(USAGE);
	});
});
