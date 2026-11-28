import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { runCli } from "../../src/cli/revCli";
import { TOOLS, runTool } from "../../src/lmtools/tools";
import type { ToolContext } from "../../src/lmtools/tools";
import { revFixture, v310Lines } from "../rev/fieldbusFixtures";
/** The tool result minus the `revUsed` note (S6), to compare with the bare CLI JSON. */
const sansRev = (b: Record<string, any>): Record<string, any> => { const { revUsed: _r, ...rest } = b; return rest; };

const FB = resolve(__dirname, "../fixtures/fieldbus");
const io = nodeIo();
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp() {
	const dir = mkdtempSync(join(tmpdir(), "lm-fb-"));
	dirs.push(dir);
	const file = join(dir, "main.rev");
	writeFileSync(file, Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }), "latin1"));
	const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({ roots: [dir, FB], io, exists: io.exists, findMainSrc: () => [], ...over });
	return { dir, file, ctx };
}
const cli = (args: string[]) => JSON.parse(runCli(args, io).stdout);
const call = async (name: string, input: unknown, c: ToolContext) => {
	const r = await runTool(name, input, c);
	return { ok: r.ok, body: JSON.parse(r.text) as Record<string, any> };
};

describe("fieldbus card tools: registration", () => {
	it("irite_fieldbusCard is a read tool and irite_fieldbusSet a write tool with house camelCase names", () => {
		const kind = (n: string) => TOOLS.find((t) => t.name === n)?.kind;
		expect(kind("irite_fieldbusCard")).toBe("read");
		expect(kind("irite_fieldbusSet")).toBe("write");
		expect(TOOLS.find((t) => t.name === "irite_fieldbusSet")!.inputSchema.required).toEqual(["slot", "fields"]);
		for (const n of ["irite_fieldbusCard", "irite_fieldbusSet"]) expect(n).toMatch(/^irite_[A-Za-z0-9]+$/);
		const map = TOOLS.find((t) => t.name === "irite_fieldbusMap")!.inputSchema.properties;
		expect(Object.keys(map)).toEqual(expect.arrayContaining(["cardRev", "slot"]));
		const mb = TOOLS.find((t) => t.name === "irite_modbusRead")!.inputSchema.properties;
		expect(Object.keys(mb)).toEqual(expect.arrayContaining(["rev", "slot"]));
	});
});

describe("irite_fieldbusCard", () => {
	it("returns the same JSON as rev-cli fieldbus card, all slots or one", async () => {
		const t = temp();
		const all = await call("irite_fieldbusCard", { rev: t.file }, t.ctx());
		expect(all.ok).toBe(true);
		expect(sansRev(all.body)).toEqual(cli(["fieldbus", "card", t.file]));
		const one = await call("irite_fieldbusCard", { rev: t.file, slot: 3 }, t.ctx());
		expect(sansRev(one.body)).toEqual(cli(["fieldbus", "card", t.file, "--slot", "3"]));
		const none = await call("irite_fieldbusCard", { rev: t.file, slot: 2 }, t.ctx());
		expect(none).toMatchObject({ ok: false, body: { ok: false, error: "No fieldbus card configuration in slot 2" } });
	});

	it("rejects a path outside the workspace and a bad slot", async () => {
		const t = temp();
		const out = await call("irite_fieldbusCard", { rev: t.file }, t.ctx({ roots: [FB] }));
		expect(out.ok).toBe(false);
		const bad = await call("irite_fieldbusCard", { rev: t.file, slot: 7 }, t.ctx());
		expect(bad.ok).toBe(false);
	});
});

describe("irite_fieldbusSet", () => {
	it("previews by default (same JSON as the CLI dry-run) and leaves the file untouched", async () => {
		const t = temp();
		const before = readFileSync(t.file);
		const r = await call("irite_fieldbusSet", { rev: t.file, slot: 3, fields: ["FB.BYTESWAP=WORD"] }, t.ctx());
		expect(r.ok).toBe(true);
		expect(sansRev(r.body)).toEqual(cli(["fieldbus", "set", t.file, "--slot", "3", "FB.BYTESWAP=WORD"]));
		expect(r.body.dryRun).toBe(true);
		expect(readFileSync(t.file).equals(before)).toBe(true);
	});

	it("apply=true writes only after confirmation, with backup", async () => {
		const t = temp();
		const writes: string[] = [];
		const asked: string[] = [];
		const r = await call("irite_fieldbusSet", { rev: t.file, slot: 3, fields: ["FB.BYTESWAP=WORD"], apply: true }, t.ctx({
			confirmWrite: async (plan) => (asked.push(plan.command), true),
		}));
		expect(r.ok).toBe(true);
		expect(r.body).toMatchObject({ dryRun: false, changes: [{ op: "setKey", key: "FB.BYTESWAP", to: "WORD" }] });
		expect(asked).toEqual(["fieldbus set"]);
		expect(readFileSync(t.file).toString("latin1")).toContain("FB.BYTESWAP#3=WORD");
		expect(readFileSync(join(t.dir, "main.rev.bak")).toString("latin1")).toContain("FB.BYTESWAP#3=BYTE");
		expect(writes).toEqual([]);
	});

	it("declined confirmation writes nothing; CLI option tokens in fields are refused", async () => {
		const t = temp();
		const before = readFileSync(t.file);
		const no = await call("irite_fieldbusSet", { rev: t.file, slot: 3, fields: ["FB.BYTESWAP=WORD"], apply: true }, t.ctx({ confirmWrite: async () => false }));
		expect(no.ok).toBe(false);
		const flag = await call("irite_fieldbusSet", { rev: t.file, slot: 3, fields: ["--write"], apply: true }, t.ctx({ confirmWrite: async () => true }));
		expect(flag.ok).toBe(false);
		expect(readFileSync(t.file).equals(before)).toBe(true);
	});
});

describe("irite_fieldbusMap / irite_modbusRead with a .rev card", () => {
	it("fieldbusMap cardRev + slot equals the CLI --rev", async () => {
		const t = temp();
		const r = await call("irite_fieldbusMap", { rev: FB, cardRev: t.file, slot: 3 }, t.ctx());
		expect(r.ok).toBe(true);
		expect(sansRev(r.body)).toEqual(cli(["fieldbus", "map", FB, "--rev", t.file, "--slot", "3"]));
		expect(r.body.config.swap).toBe("Byte");
		const manual = await call("irite_fieldbusMap", { rev: FB, cardRev: t.file, swap: "Word" }, t.ctx());
		expect(manual.body.config.swap).toBe("Word");
	});

	it("modbusRead map + rev decodes with the card swap; rev without map is refused", async () => {
		const t = temp();
		const read = async () => ({ ok: true as const, registers: [0, 7, 1, 0] });
		const r = await call("irite_modbusRead", { host: "h", map: FB, rev: t.file }, t.ctx({ modbusRead: read }));
		expect(r.body).toMatchObject({ ok: true, swap: "Byte" });
		const bad = await call("irite_modbusRead", { host: "h", address: 1, count: 1, rev: t.file }, t.ctx({ modbusRead: read }));
		expect(bad).toMatchObject({ ok: false, body: { error: "rev and slot only apply together with map" } });
	});
});
