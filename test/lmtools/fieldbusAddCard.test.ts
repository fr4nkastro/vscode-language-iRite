import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { runCli } from "../../src/cli/revCli";
import { TOOLS, runTool } from "../../src/lmtools/tools";
import type { ToolContext } from "../../src/lmtools/tools";
import { revFixture } from "../rev/fieldbusFixtures";
/** The tool result minus the `revUsed` note (S6), to compare with the bare CLI JSON. */
const sansRev = (b: Record<string, any>): Record<string, any> => { const { revUsed: _r, ...rest } = b; return rest; };

const io = nodeIo();
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp() {
	const dir = mkdtempSync(join(tmpdir(), "lm-fbadd-"));
	dirs.push(dir);
	const file = join(dir, "main.rev");
	writeFileSync(file, Buffer.from(revFixture({ assembly: "rev1280.v310.dll", hardware: "0,0,0,0,0,0", fb: [] }), "latin1"));
	const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({ roots: [dir], io, exists: io.exists, findMainSrc: () => [], ...over });
	return { dir, file, ctx };
}
const call = async (input: unknown, c: ToolContext) => {
	const r = await runTool("irite_fieldbusAddCard", input, c);
	return { ok: r.ok, body: JSON.parse(r.text) as Record<string, any> };
};

describe("irite_fieldbusAddCard", () => {
	it("is a write tool with required slot 1..6", () => {
		const t = TOOLS.find((x) => x.name === "irite_fieldbusAddCard")!;
		expect(t.kind).toBe("write");
		expect(t.inputSchema.required).toEqual(["slot"]);
		expect(t.inputSchema.properties.slot).toMatchObject({ type: "integer", minimum: 1, maximum: 6 });
		expect(Object.keys(t.inputSchema.properties).sort()).toEqual(["apply", "rev", "slot"]);
	});

	it("previews by default (same JSON as the CLI dry-run) and leaves the file untouched", async () => {
		const t = temp();
		const before = readFileSync(t.file);
		const r = await call({ rev: t.file, slot: 2 }, t.ctx());
		expect(r.ok).toBe(true);
		expect(sansRev(r.body)).toEqual(JSON.parse(runCli(["fieldbus", "add-card", t.file, "--slot", "2"], io).stdout));
		expect(r.body.dryRun).toBe(true);
		expect(readFileSync(t.file).equals(before)).toBe(true);
	});

	it("apply=true writes only after confirmation, with backup; declined writes nothing", async () => {
		const t = temp();
		const before = readFileSync(t.file);
		const no = await call({ rev: t.file, slot: 2, apply: true }, t.ctx({ confirmWrite: async () => false }));
		expect(no.ok).toBe(false);
		expect(readFileSync(t.file).equals(before)).toBe(true);
		const asked: string[] = [];
		const r = await call({ rev: t.file, slot: 2, apply: true }, t.ctx({ confirmWrite: async (p) => (asked.push(p.command), true) }));
		expect(r.ok).toBe(true);
		expect(asked).toEqual(["fieldbus add-card"]);
		expect(readFileSync(t.file).toString("latin1")).toContain("HARDWARE=0,8,0,0,0,0");
		expect(readFileSync(join(t.dir, "main.rev.bak")).equals(before)).toBe(true);
	});

	it("an occupied slot is refused and a bad slot is rejected by the schema", async () => {
		const t = temp();
		await call({ rev: t.file, slot: 2, apply: true }, t.ctx({ confirmWrite: async () => true }));
		const after = readFileSync(t.file);
		const occ = await call({ rev: t.file, slot: 2, apply: true }, t.ctx({ confirmWrite: async () => true }));
		expect(occ.ok).toBe(false);
		expect(occ.body.error).toContain("not free");
		expect(readFileSync(t.file).equals(after)).toBe(true);
		expect((await call({ rev: t.file, slot: 7 }, t.ctx())).ok).toBe(false);
		expect((await call({ rev: t.file }, t.ctx())).ok).toBe(false);
	});
});
