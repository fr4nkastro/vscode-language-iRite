import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { TOOLS, runTool } from "../../src/lmtools/tools";
import type { ToolContext } from "../../src/lmtools/tools";
import { revFixture, v310Lines } from "../rev/fieldbusFixtures";

const FB = resolve(__dirname, "../fixtures/fieldbus");
const SAMPLE = resolve(__dirname, "../fixtures/rev/sample.rev");
const io = nodeIo();
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Project folder with main.src, main.rev (no card) and card.rev (card in slot 3). */
function project() {
	const dir = mkdtempSync(join(tmpdir(), "lm-active-"));
	dirs.push(dir);
	copyFileSync(join(FB, "main.src"), join(dir, "main.src"));
	copyFileSync(join(FB, "bus.iri"), join(dir, "bus.iri"));
	writeFileSync(join(dir, "main.rev"), Buffer.from(revFixture({ fb: [] }), "latin1"));
	writeFileSync(join(dir, "card.rev"), Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3) }), "latin1"));
	const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({ roots: [dir], io, exists: io.exists, findMainSrc: () => [join(dir, "main.src")], ...over });
	const active = (file: string | undefined, reason: string) => (_d: string) => ({ path: file ? join(dir, file) : undefined, reason }) as { path?: string; reason: string };
	return { dir, ctx, active };
}
const call = async (name: string, input: unknown, c: ToolContext) => {
	const r = await runTool(name, input, c);
	return { ok: r.ok, body: JSON.parse(r.text) as Record<string, any> };
};

describe("active .rev default: card family (irite_fieldbusCard)", () => {
	it("omitted rev uses the active .rev and names file, slots and reason", async () => {
		const p = project();
		const r = await call("irite_fieldbusCard", {}, p.ctx({ activeRev: p.active("card.rev", "saved") }));
		expect(r.ok).toBe(true);
		expect(r.body.revUsed).toEqual({ file: "card.rev", reason: "saved", slots: [3] });
		expect(r.body.cards[0].slot).toBe(3);
	});
	it("ask and none fail asking for rev or the selector command", async () => {
		const p = project();
		for (const reason of ["ask", "none"]) {
			const r = await call("irite_fieldbusCard", {}, p.ctx({ activeRev: p.active(undefined, reason) }));
			expect(r.ok).toBe(false);
			expect(r.body.error).toContain('pass "rev"');
			expect(r.body.error).toContain("iRite: Select active .rev");
		}
	});
	it("explicit rev wins (reason explicit) and stays confined", async () => {
		const p = project();
		const r = await call("irite_fieldbusCard", { rev: join(p.dir, "card.rev") }, p.ctx({ activeRev: p.active("main.rev", "main") }));
		expect(r.body.revUsed).toMatchObject({ file: "card.rev", reason: "explicit" });
		const out = await call("irite_fieldbusCard", { rev: SAMPLE }, p.ctx({ activeRev: p.active("main.rev", "main") }));
		expect(out.ok).toBe(false);
		expect(out.body.error).toContain("outside the open workspace");
	});
	it("without a provider the project main.rev is used as before", async () => {
		const p = project();
		const r = await call("irite_fieldbusCard", {}, p.ctx());
		expect(r.ok).toBe(true);
		expect(r.body.revUsed).toMatchObject({ file: "main.rev", reason: "main" });
		expect(r.body.cards).toEqual([]);
	});
});

describe("active .rev default: screens/widgets/dbSchema family", () => {
	it("each reads the active .rev and names it", async () => {
		const p = project();
		copyFileSync(SAMPLE, join(p.dir, "other.rev"));
		const c = p.ctx({ activeRev: p.active("other.rev", "only") });
		for (const name of ["irite_screens", "irite_widgets", "irite_dbSchema"]) {
			const r = await call(name, {}, c);
			expect(r.ok, name).toBe(true);
			expect(r.body.revUsed, name).toEqual({ file: "other.rev", reason: "only" });
		}
		const none = await call("irite_screens", {}, p.ctx({ activeRev: p.active(undefined, "ask") }));
		expect(none.ok).toBe(false);
		const noProvider = await call("irite_screens", {}, p.ctx());
		expect(noProvider.body.revUsed).toEqual({ file: "main.rev", reason: "main" });
	});
});

describe("active .rev default: fieldbusMap card source", () => {
	it("defaults cardRev to the active .rev when it has a card", async () => {
		const p = project();
		const r = await call("irite_fieldbusMap", { rev: p.dir }, p.ctx({ activeRev: p.active("card.rev", "saved") }));
		expect(r.ok).toBe(true);
		expect(r.body.cardSource.slot).toBe(3);
		expect(r.body.revUsed).toEqual({ file: "card.rev", reason: "saved", slot: 3 });
	});
	it("runs without card config and says so when the active .rev has no card", async () => {
		const p = project();
		const r = await call("irite_fieldbusMap", { rev: p.dir }, p.ctx({ activeRev: p.active("main.rev", "main") }));
		expect(r.ok).toBe(true);
		expect(r.body.cardSource).toBeUndefined();
		expect(r.body.revUsed).toBeUndefined();
		expect(r.body.messages.some((m: any) => m.code === "card-source-none" && m.text.includes("main.rev") && m.text.includes("no fieldbus card"))).toBe(true);
	});
	it("explicit cardRev wins; no provider leaves the old behavior", async () => {
		const p = project();
		const e = await call("irite_fieldbusMap", { rev: p.dir, cardRev: join(p.dir, "card.rev") }, p.ctx({ activeRev: p.active("main.rev", "main") }));
		expect(e.body.revUsed).toEqual({ file: "card.rev", reason: "explicit", slot: 3 });
		const n = await call("irite_fieldbusMap", { rev: p.dir }, p.ctx());
		expect(n.body.cardSource).toBeUndefined();
		expect(n.body.revUsed).toBeUndefined();
		expect(n.body.messages.some((m: any) => m.code === "card-source-none")).toBe(false);
	});
});

describe("active .rev default: modbusRead with map", () => {
	it("uses the active card and names it", async () => {
		const p = project();
		const read = async () => ({ ok: true as const, registers: [0, 7, 1, 0] });
		const r = await call("irite_modbusRead", { host: "h", map: p.dir }, p.ctx({ modbusRead: read, activeRev: p.active("card.rev", "saved") }));
		expect(r.body).toMatchObject({ ok: true, swap: "Byte", revUsed: { file: "card.rev", reason: "saved", slot: 3 } });
		const n = await call("irite_modbusRead", { host: "h", map: p.dir }, p.ctx({ modbusRead: read }));
		expect(n.body.revUsed).toBeUndefined();
	});
});

describe("active .rev default: write tools", () => {
	it("preview of fieldbusSet / regenIri names the active .rev; ask fails; explicit wins; no provider unchanged", async () => {
		const p = project();
		const c = p.ctx({ activeRev: p.active("card.rev", "saved") });
		const r = await call("irite_fieldbusSet", { slot: 3, fields: ["FB.BYTESWAP=WORD"] }, c);
		expect(r.ok).toBe(true);
		expect(r.body.dryRun).toBe(true);
		expect(r.body.revUsed).toEqual({ file: "card.rev", reason: "saved", slot: 3 });
		const g = await call("irite_regenIri", {}, c);
		expect(g.body.revUsed).toEqual({ file: "card.rev", reason: "saved" });
		const a = await call("irite_fieldbusAddCard", { slot: 1 }, p.ctx({ activeRev: p.active(undefined, "ask") }));
		expect(a.ok).toBe(false);
		expect(a.body.error).toContain('pass "rev"');
		const e = await call("irite_fieldbusSet", { rev: join(p.dir, "card.rev"), slot: 3, fields: ["FB.BYTESWAP=WORD"] }, p.ctx({ activeRev: p.active("main.rev", "main") }));
		expect(e.body.revUsed).toMatchObject({ file: "card.rev", reason: "explicit" });
		const n = await call("irite_widgetRm", { id: 1 }, p.ctx());
		expect(n.body.revUsed).toEqual({ file: "main.rev", reason: "main" });
	});
});

describe("irite_modbusProbeSize", () => {
	const def = () => TOOLS.find((t) => t.name === "irite_modbusProbeSize")!;
	it("is a read tool with the house name and requires host and base", () => {
		expect(def().kind).toBe("read");
		expect(def().name).toMatch(/^irite_[A-Za-z0-9]+$/);
		expect(def().inputSchema.required).toEqual(["host", "base"]);
	});
	it("package.json describes it read-only and with the identical schema", () => {
		const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8"));
		const d = pkg.contributes.languageModelTools.find((t: any) => t.name === "irite_modbusProbeSize");
		expect(d.inputSchema).toEqual(def().inputSchema);
		expect(d.modelDescription).toMatch(/read.only/i);
		expect(d.modelDescription).toContain("FC03/FC04");
		expect(d.modelDescription).toMatch(/user named/);
	});
	// A reader that answers up to register 20 of the image (base 0) and exception 02 past it.
	const reader = async (o: { address: number; count: number }) =>
		o.address + o.count <= 20 ? { ok: true as const, registers: Array(o.count).fill(0) } : { ok: false as const, error: { kind: "exception" as const, code: 2, message: "Illegal Data Address" } };
	it("runs with type and size and an injected reader", async () => {
		const p = project();
		const r = await call("irite_modbusProbeSize", { host: "10.0.0.5", base: 0, type: "INT32", size: 10 }, p.ctx({ modbusRead: reader as never }));
		expect(r.ok).toBe(true);
		expect(r.body).toMatchObject({ ok: true, command: "modbus probe-size", type: "INT32", size: 10 });
		expect(r.body.revUsed).toBeUndefined();
	});
	it("defaults rev to the active .rev with slot and side and names it", async () => {
		const p = project();
		const r = await call("irite_modbusProbeSize", { host: "10.0.0.5", base: 0, slot: 3, side: "input" }, p.ctx({ modbusRead: reader as never, activeRev: p.active("card.rev", "saved") }));
		expect(r.ok).toBe(true);
		expect(r.body.revUsed).toEqual({ file: "card.rev", reason: "saved", slot: 3 });
		expect(r.body.cardSource).toMatchObject({ slot: 3, side: "input" });
		const ask = await call("irite_modbusProbeSize", { host: "h", base: 0, slot: 3, side: "input" }, p.ctx({ modbusRead: reader as never, activeRev: p.active(undefined, "ask") }));
		expect(ask.ok).toBe(false);
		expect(ask.body.error).toContain('pass "rev"');
		const missing = await call("irite_modbusProbeSize", { host: "h", base: 0 }, p.ctx({ modbusRead: reader as never }));
		expect(missing.ok).toBe(false);
	});
});
