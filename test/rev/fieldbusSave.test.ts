import { describe, expect, it } from "vitest";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { fieldbusRaw, fieldbusSettings, readFieldbusCards } from "../../src/rev/fieldbus";
import { FieldbusSaveError, applyFieldbusValues, atomicFieldbusWrite, planFieldbusSave, saveFieldbus, validateFieldbusReadback } from "../../src/rev/fieldbusSave";
import { parseRev } from "../../src/rev";
import { V308_LINES, revFixture, v310Lines } from "./fieldbusFixtures";

const buf = (t: string) => Buffer.from(t, "latin1");
const lines = (t: string) => t.split("\n");
const diffLines = (a: string, b: string) => lines(a).map((l, i) => [l, lines(b)[i]]).filter(([x, y]) => x !== y);

describe("planFieldbusSave", () => {
	const v310 = () => revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) });

	it("no edits / same value: undefined", () => {
		expect(planFieldbusSave(buf(v310()), [])).toBeUndefined();
		expect(planFieldbusSave(buf(v310()), [{ slot: 3, key: "FB.BYTESWAP", value: "BYTE" }])).toBeUndefined();
	});

	it("changes only the edited lines and ConfigHash (v310, CRLF, BOM)", () => {
		const t = v310();
		const plan = planFieldbusSave(buf(t), [{ slot: 3, key: "FB.BYTESWAP", value: "WORD" }, { slot: 3, key: "FB.NETWORK.IPADDRESS", value: "10.0.0.7" }])!;
		const out = plan.bytes.toString("latin1");
		const d = diffLines(t, out);
		expect(d).toHaveLength(3);
		expect(d[0][0]).toContain("<ConfigHash");
		expect(d[1]).toEqual(["FB.BYTESWAP#3=BYTE\r", "FB.BYTESWAP#3=WORD\r"]);
		expect(d[2]).toEqual(["FB.NETWORK.IPADDRESS#3=0.0.0.0\r", "FB.NETWORK.IPADDRESS#3=10.0.0.7\r"]);
		expect(out.startsWith("\u00EF\u00BB\u00BF")).toBe(true);
		expect(readConfigHash(out)).toBe(computeConfigHash(out));
		expect(readConfigHash(out)).not.toBe(readConfigHash(t));
		expect(plan.hashChanged).toBe(true);
		expect(plan.changes.map(({ key }) => key)).toEqual(["FB.BYTESWAP", "FB.NETWORK.IPADDRESS"]);
		expect(fieldbusSettings(plan.cards[0])).toMatchObject({ byteSwap: "WORD", ipAddress: "10.0.0.7" });
	});

	it("preserves odd values (single space) and escapes & < > when writing text", () => {
		const plan = planFieldbusSave(buf(v310()), [{ slot: 3, key: "FB.INPUT.NAME", value: "A&B<C>" }])!;
		const out = plan.bytes.toString("latin1");
		expect(out).toContain("FB.INPUT.NAME#3=A&amp;B&lt;C&gt;\r\n");
		expect(out).toContain("FB.PROFIBUS.SERIALNUMBER#3= \r\n");
		expect(out).toContain("FB.PRODUCTNAME#3=Card &amp; &lt;x&gt;\r\n");
		expect(fieldbusRaw(readFieldbusCards(parseRev(out))[0], "FB.INPUT.NAME")).toBe("A&B<C>");
	});

	it("writes non-ASCII names as UTF-8 bytes", () => {
		const out = planFieldbusSave(buf(v310()), [{ slot: 3, key: "FB.INPUT.NAME", value: "Peso ñ" }])!.bytes;
		expect(out.includes(Buffer.from("FB.INPUT.NAME#3=Peso ñ\r\n", "utf8"))).toBe(true);
	});

	it("keeps LF endings of an LF-only Config and stores the normalized size", () => {
		const t = revFixture({ crlf: false, fb: V308_LINES });
		const plan = planFieldbusSave(buf(t), [{ slot: 3, key: "FB.SIZE", value: 6 }])!;
		expect(plan.bytes.toString("latin1")).toContain("FB.SIZE#3=8\nFB.DVCNET#3=63\n");
		expect(plan.warnings.join("\n")).toContain("adjusted to 8");
	});

	it("a type change writes the derived size too", () => {
		const plan = planFieldbusSave(buf(v310()), [{ slot: 3, key: "FB.OUTPUT.TYPE", value: "BOOL" }])!;
		expect(plan.changes.map(({ key, value }) => [key, value])).toEqual([["FB.OUTPUT.TYPE", "BOOL"], ["FB.OUTPUT.SIZE", "32"]]);
		expect(plan.bytes.toString("latin1")).toContain("FB.OUTPUT.SIZE#3=32\r\n");
	});

	it("invalid edits, missing slot, missing ConfigHash: throw", () => {
		expect(() => planFieldbusSave(buf(v310()), [{ slot: 3, key: "FB.BYTESWAP", value: "x" }])).toThrow(FieldbusSaveError);
		expect(() => planFieldbusSave(buf(v310()), [{ slot: 2, key: "FB.BYTESWAP", value: "NONE" }])).toThrow(/Slot 2 has no fieldbus card/);
		expect(() => planFieldbusSave(buf(v310().replace(/<ConfigHash[^>]*>/, "")), [{ slot: 3, key: "FB.BYTESWAP", value: "NONE" }])).toThrow(/Missing ConfigHash/);
	});

	it("never adds or removes lines and never edits HARDWARE", () => {
		const t = v310();
		const out = planFieldbusSave(buf(t), [{ slot: 3, key: "FB.PROFIBUS.NODEADDRESS", value: 100 }])!.bytes.toString("latin1");
		expect(lines(out)).toHaveLength(lines(t).length);
		expect(out).toContain("HARDWARE=3,5,8,0,0,0\r\n");
		expect(() => applyFieldbusValues(t, [{ slot: 3, key: "FB.NOPE", value: "1", input: "1", unchanged: false, warnings: [] }])).toThrow(/line not found/);
	});

	it("readback validation rejects a stray change", () => {
		const t = v310();
		const plan = planFieldbusSave(buf(t), [{ slot: 3, key: "FB.BYTESWAP", value: "WORD" }])!;
		const evil = buf(plan.bytes.toString("latin1").replace("STRM.STREAM#1=1", "STRM.STREAM#1=2"));
		expect(() => validateFieldbusReadback(buf(t), evil, plan.changes)).toThrow(/post-check failed/);
	});
});

describe("saveFieldbus workflow", () => {
	const t = revFixture({ fb: V308_LINES });
	const edits = [{ slot: 3, key: "FB.PRFBUS", value: 100 }];
	const mk = (disk: { b: Buffer }, log: string[], confirm = true) => ({
		read: () => disk.b,
		confirm: async () => (log.push("confirm"), confirm),
		backup: () => void log.push("backup"),
		write: (b: Buffer) => { log.push("write"); disk.b = b; },
		noChanges: () => void log.push("noChanges"),
	});

	it("order: confirm, backup, write; returns the new cards", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		const cards = await saveFieldbus(buf(t), edits, mk(disk, log));
		expect(log).toEqual(["confirm", "backup", "write"]);
		expect(fieldbusRaw(cards![0], "FB.PRFBUS")).toBe("100");
		expect(readConfigHash(disk.b.toString("latin1"))).toBe(computeConfigHash(disk.b.toString("latin1")));
	});

	it("declined: nothing written; no changes: noChanges", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		expect(await saveFieldbus(buf(t), edits, mk(disk, log, false))).toBeUndefined();
		expect(log).toEqual(["confirm"]);
		expect(disk.b.equals(buf(t))).toBe(true);
		const l2: string[] = [];
		await saveFieldbus(buf(t), [{ slot: 3, key: "FB.PRFBUS", value: 126 }], mk(disk, l2));
		expect(l2).toEqual(["noChanges"]);
	});

	it("refuses a stale file (bytes changed) and an unexpected ConfigHash", async () => {
		const disk = { b: buf(t + " ") };
		const log: string[] = [];
		await expect(saveFieldbus(buf(t), edits, mk(disk, log))).rejects.toThrow(/changed on disk/);
		expect(log).toEqual([]);
		const disk2 = { b: buf(t) };
		await expect(saveFieldbus(buf(t), edits, mk(disk2, log), { expectedConfigHash: "1 2 3 " })).rejects.toThrow(/expected value/);
		expect(log).toEqual([]);
		await expect(saveFieldbus(buf(t), edits, mk(disk2, log), { expectedConfigHash: readConfigHash(t) })).resolves.toBeDefined();
	});

	it("file changing during the confirmation aborts before the backup", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		const io = { ...mk(disk, log), confirm: async () => { disk.b = buf(t + " "); return true; } };
		await expect(saveFieldbus(buf(t), edits, io)).rejects.toThrow(/changed on disk/);
		expect(log).toEqual([]);
	});

	it("readback mismatch after the write reports the restore message", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		const io = { ...mk(disk, log), write: (b: Buffer) => { disk.b = Buffer.concat([b, Buffer.from(" ")]); } };
		await expect(saveFieldbus(buf(t), edits, io)).rejects.toThrow(/restore the backup/);
	});

	it("atomic write helper writes the temp file then renames", () => {
		const calls: string[] = [];
		atomicFieldbusWrite("a.rev", "a.rev.tmp", buf("x"), { writeTemp: (p) => void calls.push(`w:${p}`), rename: (f, to) => void calls.push(`r:${f}>${to}`) });
		expect(calls).toEqual(["w:a.rev.tmp", "r:a.rev.tmp>a.rev"]);
	});
});
