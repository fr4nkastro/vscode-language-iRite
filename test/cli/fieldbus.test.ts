import { existsSync, readFileSync } from "node:fs";
import * as net from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli, runCliAsync } from "../../src/cli/revCli";
import type { CliIo } from "../../src/cli/revCli";
import type { ReadOptions, ReadResult } from "../../src/modbus/client";

const FB = join(__dirname, "../fixtures/fieldbus");
const io: CliIo = {
	readText: (p) => (existsSync(p) ? readFileSync(p, "utf8") : undefined),
	readBinary: (p) => (existsSync(p) ? readFileSync(p) : undefined),
	exists: existsSync,
};
const parse = (r: { stdout: string }) => JSON.parse(r.stdout);

describe("cli: fieldbus map", () => {
	it("prints the inferred map as JSON (project dir and main.src)", () => {
		const r = runCli(["fieldbus", "map", FB], io);
		expect(r.code).toBe(0);
		const b = parse(r);
		expect(b).toMatchObject({ ok: true, command: "fieldbus map", project: join(FB, "main.src"), config: {} });
		expect(b.ports).toHaveLength(1);
		expect(b.ports[0]).toMatchObject({ port: 1, direction: "toMaster", api: "SetImage" });
		expect(b.ports[0].entries.map((e: any) => [e.name, e.slot, e.registers.first])).toEqual([["a", 1, 400257], ["b", 2, 400259]]);
		expect(parse(runCli(["fieldbus", "map", join(FB, "main.src")], io)).ports).toEqual(b.ports);
	});

	it("passes the manual card config", () => {
		const b = parse(runCli(["fieldbus", "map", FB, "--swap", "Word", "--register-base", "400001", "--output-type", "int32", "--output-size", "20"], io));
		expect(b.config).toEqual({ swap: "Word", registerBase: 400001, outputType: "int32", outputSize: 20 });
		expect(b.ports[0].swap).toBe("Word");
		expect(b.ports[0].entries[0].registers.first).toBe(400001);
	});

	it("usage errors exit 2 with an exact message", () => {
		const msg = (args: string[]) => {
			const r = runCli(["fieldbus", ...args], io);
			return [r.code, parse(r).error];
		};
		expect(msg([])).toEqual([2, "Missing fieldbus subcommand (map, card, set, add-card)"]);
		expect(msg(["nope"])).toEqual([2, 'Unknown fieldbus subcommand "nope" (expected map, card, set, add-card)']);
		expect(msg(["map"])).toEqual([2, "Missing <projectDir|main.src>"]);
		expect(msg(["map", FB, "--swap", "Sideways"])).toEqual([2, '--swap must be one of None, Byte, Word, Both, got "Sideways"']);
		expect(msg(["map", FB, "--bogus", "1"])).toEqual([2, "Unknown option --bogus"]);
		expect(msg(["map", FB, "--output-size"])).toEqual([2, "Missing value for --output-size"]);
	});

	it("exits 1 when there is no project", () => {
		const r = runCli(["fieldbus", "map", join(FB, "nothing")], io);
		expect(r.code).toBe(1);
		expect(parse(r)).toMatchObject({ ok: false, command: "fieldbus map" });
	});
});

const fake = (registers: number[], seen: ReadOptions[] = []) => async (o: ReadOptions): Promise<ReadResult> => {
	seen.push(o);
	return { ok: true, registers };
};
const run = (args: string[], regs: number[] = [1, 2], seen: ReadOptions[] = []) => runCliAsync(["modbus", "read", ...args], io, { modbusRead: fake(regs, seen) });

describe("cli: modbus read", () => {
	it("reads with a 0-based address and decodes", async () => {
		const seen: ReadOptions[] = [];
		const r = await run(["--host", "10.0.0.5", "--address", "256", "--count", "2", "--type", "int32"], [0, 5], seen);
		expect(r.code).toBe(0);
		expect(parse(r)).toMatchObject({ ok: true, command: "modbus read", host: "10.0.0.5", port: 502, unit: 1, fn: 3, address: 256, modicon: 400257, count: 2, type: "int32", swap: "None", registers: [0, 5], values: [5] });
		expect(seen).toEqual([{ host: "10.0.0.5", port: 502, unitId: 1, timeoutMs: 2000, fn: 3, address: 256, quantity: 2 }]);
	});

	it("Modicon 4xxxxx / 3xxxxx addresses set the function", async () => {
		const seen: ReadOptions[] = [];
		await run(["--host", "h", "--address", "400257", "--count", "2"], [1, 2], seen);
		await run(["--host", "h", "--address", "300001", "--count", "1"], [1], seen);
		expect(seen.map((o) => [o.fn, o.address])).toEqual([[3, 256], [4, 0]]);
		const r = await run(["--host", "h", "--address", "300001", "--count", "1", "--fn", "3"]);
		expect([r.code, parse(r).error]).toEqual([2, "--fn 3 contradicts Modicon address 300001 (function 4)"]);
	});

	it("passes options through and applies --swap/--type", async () => {
		const seen: ReadOptions[] = [];
		const r = await run(["--host", "h", "--port", "1502", "--unit", "7", "--fn", "4", "--address", "0", "--count", "2", "--timeout-ms", "50", "--type", "int32", "--swap", "Word"], [1, 0], seen);
		expect(parse(r)).toMatchObject({ port: 1502, unit: 7, fn: 4, swap: "Word", values: [1] });
		expect(seen[0]).toMatchObject({ port: 1502, unitId: 7, fn: 4, timeoutMs: 50 });
	});

	it("usage errors exit 2 with an exact message and do not read", async () => {
		const seen: ReadOptions[] = [];
		const msg = async (args: string[]) => {
			const r = await run(args, [1], seen);
			return [r.code, parse(r).error];
		};
		expect(await msg(["--address", "1", "--count", "1"])).toEqual([2, "Missing --host <ip>"]);
		expect(await msg(["--host", "h", "--count", "1"])).toEqual([2, "Missing --address <n> (or --map <projectDir>)"]);
		expect(await msg(["--host", "h", "--address", "1"])).toEqual([2, "Missing --count <n>"]);
		expect(await msg(["--host", "h", "--address", "1", "--count", "1", "--fn", "6"])).toEqual([2, '--fn must be 3 or 4 (read only), got "6"']);
		expect(await msg(["--host", "h", "--address", "1", "--count", "126"])).toEqual([2, '--count must be an integer from 1 to 125, got "126"']);
		expect(await msg(["--host", "h", "--address", "70000", "--count", "1"])).toEqual([2, '--address must be a 0-based address (0..65535) or a Modicon 3xxxxx/4xxxxx register, got "70000"']);
		expect(await msg(["--host", "h", "--address", "1", "--count", "1", "--type", "float"])).toEqual([2, '--type must be one of int16, uint16, int32, uint32, real32, got "float"']);
		expect(seen).toEqual([]);
	});

	it("modbus write is refused: writes are not supported", async () => {
		const seen: ReadOptions[] = [];
		const r = await runCliAsync(["modbus", "write", "--host", "h", "--address", "1", "--value", "3"], io, { modbusRead: fake([], seen) });
		expect(r.code).toBe(2);
		expect(parse(r)).toEqual({ ok: false, command: "modbus write", error: "Writes are not supported: rev-cli modbus is read-only (only function codes 3 and 4 are used)" });
		expect(seen).toEqual([]);
	});

	it("reports device errors as exit 1 JSON", async () => {
		const r = await runCliAsync(["modbus", "read", "--host", "h", "--address", "1", "--count", "1"], io, {
			modbusRead: async () => ({ ok: false, error: { kind: "exception", message: "Modbus exception 2: Illegal Data Address", code: 2, name: "Illegal Data Address" } }),
		});
		expect(r.code).toBe(1);
		expect(parse(r)).toEqual({ ok: false, command: "modbus read", error: "Modbus exception 2: Illegal Data Address", kind: "exception", code: 2 });
	});

	it("--map reads the inferred toMaster range and decodes by name", async () => {
		const seen: ReadOptions[] = [];
		const r = await run(["--host", "h", "--map", FB], [0, 7, 1, 0], seen);
		expect(r.code).toBe(0);
		const b = parse(r);
		expect(seen[0]).toMatchObject({ fn: 3, address: 256, quantity: 4 });
		expect(b).toMatchObject({ ok: true, modicon: 400257, count: 4, registers: [0, 7, 1, 0] });
		expect(b.values.map((v: any) => [v.name, v.register, v.value])).toEqual([["a", 400257, 7], ["b", 400259, 65536]]);
	});

	it("--map conflicts with --address", async () => {
		const r = await run(["--host", "h", "--map", FB, "--address", "1"]);
		expect([r.code, parse(r).error]).toEqual([2, "--map cannot be combined with --address, --count or --type"]);
	});

	it("talks to a local Modbus TCP server (FC03)", async () => {
		const server = net.createServer((s) => s.on("data", (d) => {
			const res = Buffer.alloc(13);
			d.copy(res, 0, 0, 2);
			res.writeUInt16BE(7, 4);
			res[6] = d[6];
			res[7] = d[7];
			res[8] = 4;
			res.writeUInt16BE(1, 9);
			res.writeUInt16BE(2, 11);
			s.write(res);
		}));
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		try {
			const port = (server.address() as net.AddressInfo).port;
			const r = await runCliAsync(["modbus", "read", "--host", "127.0.0.1", "--port", String(port), "--address", "400257", "--count", "2", "--type", "int32"], io);
			expect(parse(r)).toMatchObject({ ok: true, registers: [1, 2], values: [65538], fn: 3, address: 256 });
		} finally {
			await new Promise((r) => server.close(r));
		}
	});
});

describe("cli: help and existing commands", () => {
	it("lists the new commands in the help", () => {
		const r = runCli(["--help"], io);
		expect(r.stdout).toContain("fieldbus map <project-dir|main.src>");
		expect(r.stdout).toContain("modbus read --host <ip>");
		expect(r.stdout).toContain("there is no modbus write");
	});

	it("an existing command through the async entry behaves as before", async () => {
		const rev = join(__dirname, "../fixtures/editor/main.rev");
		const a = runCli(["screens", rev], io);
		const b = await runCliAsync(["screens", rev], io);
		expect(b).toEqual(a);
		expect(a.code).toBe(0);
		expect(runCli(["bogus", rev], io).code).toBe(2);
	});
});
