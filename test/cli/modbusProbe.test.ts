import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeIo } from "../../src/cli/nodeIo";
import { runCliAsync, USAGE } from "../../src/cli/revCli";
import type { ReadOptions, ReadResult } from "../../src/modbus/client";
import { revFixture, v310Lines } from "../rev/fieldbusFixtures";

const io = nodeIo();
const parse = (r: { stdout: string }) => JSON.parse(r.stdout);
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const exc2: ReadResult = { ok: false, error: { kind: "exception", code: 2, name: "Illegal Data Address", message: "Modbus exception 2: Illegal Data Address" } };
const reader = (limit: number, seen: ReadOptions[] = []) => async (o: ReadOptions): Promise<ReadResult> => {
	seen.push(o);
	return o.address < limit ? { ok: true, registers: [0] } : exc2;
};
const run = (args: string[], limit = 276, seen: ReadOptions[] = []) => runCliAsync(["modbus", "probe-size", ...args], io, { modbusRead: reader(limit, seen) });
const rev = (over: Record<string, string> = {}) => {
	const dir = mkdtempSync(join(tmpdir(), "rev-cli-probe-"));
	dirs.push(dir);
	const file = join(dir, "main.rev");
	writeFileSync(file, Buffer.from(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3, over) }), "latin1"));
	return file;
};

describe("cli: modbus probe-size", () => {
	it("probes with explicit type/size and a Modicon base (4xxxxx sets FC03)", async () => {
		const seen: ReadOptions[] = [];
		const r = await run(["--host", "10.0.0.5", "--base", "400257", "--type", "INT32", "--size", "20"], 276, seen);
		expect(r.code).toBe(0);
		const b = parse(r);
		expect(b).toMatchObject({ ok: true, command: "modbus probe-size", host: "10.0.0.5", port: 502, unit: 1, fn: 3, base: 256, baseModicon: 400257, type: "INT32", size: 20, evidence: "device", confirmed: false });
		expect(b.interpretations.registers.verdict).toBe("consistent");
		expect(b.interpretations.elements.verdict).toBe("contradicted");
		expect(b.reads).toHaveLength(4);
		expect(seen.map((o) => [o.fn, o.address, o.quantity])).toEqual([[3, 275, 1], [3, 276, 1], [3, 295, 1], [3, 296, 1]]);
	});

	it("3xxxxx sets FC04; 0-based base with --fn and --port/--unit/--timeout-ms", async () => {
		const seen: ReadOptions[] = [];
		await run(["--host", "h", "--base", "300001", "--type", "INT16", "--size", "4"], 4, seen);
		expect(seen.map((o) => [o.fn, o.address])).toEqual([[4, 3], [4, 4]]);
		const seen2: ReadOptions[] = [];
		await run(["--host", "h", "--port", "1502", "--unit", "7", "--fn", "4", "--timeout-ms", "50", "--base", "10", "--type", "UINT64", "--size", "2"], 100, seen2);
		expect(seen2[0]).toMatchObject({ host: "h", port: 1502, unitId: 7, fn: 4, timeoutMs: 50, address: 11, quantity: 1 });
	});

	it("takes type and size from the card with --rev/--slot/--side (base still required)", async () => {
		const file = rev({ "FB.OUTPUT.SIZE": "20", "FB.OUTPUT.TYPE": "INT32" });
		const seen: ReadOptions[] = [];
		const r = await run(["--host", "h", "--rev", file, "--slot", "3", "--side", "output", "--base", "400257"], 276, seen);
		expect(r.code).toBe(0);
		expect(parse(r)).toMatchObject({ type: "INT32", size: 20, cardSource: { rev: file, slot: 3, side: "output" } });
		expect(seen).toHaveLength(4);
		const i = parse(await run(["--host", "h", "--rev", file, "--slot", "3", "--side", "input", "--base", "0"], 1000));
		expect(i).toMatchObject({ type: "INT32", size: 12 });
	});

	it("exit 1 when every read fails to connect, 0 when merely inconclusive", async () => {
		const args = ["modbus", "probe-size", "--host", "h", "--base", "0", "--type", "INT16", "--size", "2"];
		const conn = await runCliAsync(args, io, { modbusRead: async () => ({ ok: false, error: { kind: "connection", message: "refused", code: "ECONNREFUSED" } }) });
		expect(conn.code).toBe(1);
		expect(parse(conn)).toMatchObject({ ok: false, command: "modbus probe-size", kind: "connection" });
		const slow = await runCliAsync(args, io, { modbusRead: async () => ({ ok: false, error: { kind: "timeout", message: "No response within 2000 ms" } }) });
		expect(slow.code).toBe(0);
		expect(parse(slow).interpretations.registers.verdict).toBe("inconclusive");
	});

	it("usage errors exit 2 with exact messages and send nothing", async () => {
		const seen: ReadOptions[] = [];
		const msg = async (args: string[]) => {
			const r = await run(args, 0, seen);
			return [r.code, parse(r).error];
		};
		const ok = ["--host", "h", "--base", "0", "--type", "INT16", "--size", "2"];
		expect(await msg(ok.slice(2))).toEqual([2, "Missing --host <ip>"]);
		expect(await msg(["--host", "h", "--type", "INT16", "--size", "2"])).toEqual([2, "Missing --base <address> (0-based or Modicon 3xxxxx/4xxxxx)"]);
		expect(await msg(["--host", "h", "--base", "0", "--size", "2"])).toEqual([2, "Missing --type <INT16|UINT16|INT32|UINT32|UINT64> (or --rev/--slot/--side)"]);
		expect(await msg(["--host", "h", "--base", "0", "--type", "INT16"])).toEqual([2, "Missing --size <n> (or --rev/--slot/--side)"]);
		expect(await msg([...ok, "--fn", "6"])).toEqual([2, '--fn must be 3 or 4 (read only), got "6"']);
		expect(await msg(["--host", "h", "--base", "300001", "--fn", "3", "--type", "INT16", "--size", "2"])).toEqual([2, "--fn 3 contradicts Modicon address 300001 (function 4)"]);
		expect(await msg(["--host", "h", "--base", "70000", "--type", "INT16", "--size", "2"])).toEqual([2, '--base must be a 0-based address (0..65535) or a Modicon 3xxxxx/4xxxxx register, got "70000"']);
		expect(await msg(["--host", "h", "--base", "0", "--type", "INT8", "--size", "4"])).toEqual([2, "--type INT8 is not supported by the probe: an element is less than one 16-bit register"]);
		expect(await msg(["--host", "h", "--base", "0", "--type", "float", "--size", "4"])).toEqual([2, '--type must be one of INT16, UINT16, INT32, UINT32, UINT64, INT8, UINT8, CHAR, BOOL, got "float"']);
		expect(await msg([...ok, "--bogus", "1"])).toEqual([2, "Unknown option --bogus"]);
		expect(await msg([...ok, "--slot", "3"])).toEqual([2, "--slot and --side need --rev <file.rev>"]);
		expect(await msg(["--host", "h", "--base", "0", "--rev", "x.rev", "--slot", "3"])).toEqual([2, "--rev needs --slot <n> and --side input|output"]);
		expect(await msg(["--host", "h", "--base", "0", "--rev", "x.rev", "--slot", "3", "--side", "up"])).toEqual([2, '--side must be one of input, output, got "up"']);
		expect(await msg([...ok, "extra"])).toEqual([2, 'Unexpected argument "extra"']);
		expect(seen).toEqual([]);
	});

	it("card errors exit 1; USAGE documents probe-size", async () => {
		const r = await run(["--host", "h", "--base", "0", "--rev", join(tmpdir(), "nope-probe.rev"), "--slot", "3", "--side", "input"]);
		expect(r.code).toBe(1);
		expect(parse(r).error).toContain("Cannot read");
		expect(USAGE).toContain("modbus probe-size");
	});

	it("modbus read keeps its previous behavior and the unknown-subcommand message lists probe-size", async () => {
		const r = await runCliAsync(["modbus", "read", "--host", "h", "--address", "1", "--count", "1"], io, { modbusRead: reader(10) });
		expect(parse(r)).toMatchObject({ ok: true, command: "modbus read", registers: [0] });
		const u = await runCliAsync(["modbus", "nope"], io, {});
		expect(parse(u).error).toBe('Unknown modbus subcommand "nope" (expected read, probe-size)');
	});
});
