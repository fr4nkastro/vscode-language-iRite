import * as net from "node:net";
import { describe, expect, it } from "vitest";
import { readRegisters } from "../../src/modbus/client";
import type { ReadOptions, ReadResult } from "../../src/modbus/client";
import { planProbe, registersPerElement, runProbe } from "../../src/modbus/probe";
import type { ProbeConnection } from "../../src/modbus/probe";

const conn: ProbeConnection = { host: "h", port: 502, unitId: 1, timeoutMs: 100 };
const ok: ReadResult = { ok: true, registers: [0] };
const exc = (code: number, name = "Illegal Data Address"): ReadResult => ({ ok: false, error: { kind: "exception", code, name, message: `Modbus exception ${code}: ${name}` } });
const timeout: ReadResult = { ok: false, error: { kind: "timeout", message: "No response within 100 ms" } };
const refused: ReadResult = { ok: false, error: { kind: "connection", message: "refused", code: "ECONNREFUSED" } };

/** Fake reader answering by address from a map (default: answers). */
const fakeAt = (map: Record<number, ReadResult>, seen: ReadOptions[] = []) => async (o: ReadOptions): Promise<ReadResult> => {
	seen.push(o);
	return map[o.address] ?? ok;
};

describe("planProbe arithmetic", () => {
	it("INT16: both interpretations coincide, two reads", () => {
		const p = planProbe({ base: 256, fn: 3, type: "INT16", size: 20 });
		expect(p.regsPerElement).toBe(1);
		expect(p.interpretations.registers).toMatchObject({ lastInside: 275, firstPast: 276, registers: 20 });
		expect(p.interpretations.elements).toMatchObject({ lastInside: 275, firstPast: 276, registers: 20 });
		expect(p.reads.map((r) => r.address)).toEqual([275, 276]);
	});
	it("INT32 size 20: 20 registers vs 40 registers", () => {
		const p = planProbe({ base: 256, fn: 3, type: "INT32", size: 20 });
		expect(p.regsPerElement).toBe(2);
		expect(p.interpretations.registers).toMatchObject({ lastInside: 275, firstPast: 276, registers: 20 });
		expect(p.interpretations.elements).toMatchObject({ lastInside: 295, firstPast: 296, registers: 40 });
		expect(p.reads.map((r) => r.address)).toEqual([275, 276, 295, 296]);
		expect(p.reads.every((r) => r.fn === 3)).toBe(true);
	});
	it("UINT64 size 4 from base 0", () => {
		const p = planProbe({ base: 0, fn: 4, type: "UINT64", size: 4 });
		expect(p.regsPerElement).toBe(4);
		expect(p.interpretations.registers).toMatchObject({ lastInside: 3, firstPast: 4 });
		expect(p.interpretations.elements).toMatchObject({ lastInside: 15, firstPast: 16, registers: 16 });
		expect(p.reads.map((r) => [r.fn, r.address])).toEqual([[4, 3], [4, 4], [4, 15], [4, 16]]);
	});
	it("registers per element table; 8-bit and BOOL are unsupported", () => {
		expect(["INT16", "UINT16", "INT32", "UINT32", "UINT64"].map((t) => registersPerElement(t))).toEqual([1, 1, 2, 2, 4]);
		for (const t of ["INT8", "UINT8", "CHAR", "BOOL"]) {
			expect(registersPerElement(t)).toBeUndefined();
			expect(() => planProbe({ base: 0, fn: 3, type: t as any, size: 4 })).toThrow(`type ${t} is not supported by the probe: an element is less than one 16-bit register`);
		}
	});
	it("rejects invalid input", () => {
		expect(() => planProbe({ base: 0, fn: 3, type: "INT16", size: 0 })).toThrow("size must be an integer from 1 to 65535");
		expect(() => planProbe({ base: 0, fn: 6 as any, type: "INT16", size: 2 })).toThrow("fn must be 3 or 4");
		expect(() => planProbe({ base: 65535, fn: 3, type: "INT16", size: 2 })).toThrow("probe address 65537 is beyond 65535");
	});
});

describe("runProbe classification", () => {
	const plan = planProbe({ base: 256, fn: 3, type: "INT32", size: 20 });
	const kinds = async (map: Record<number, ReadResult>) => {
		const r = await runProbe(plan, fakeAt(map), conn);
		return [r.interpretations.registers.verdict, r.interpretations.elements.verdict];
	};
	it("registers consistent, elements contradicted (device ends at 20 registers)", async () => {
		expect(await kinds({ 276: exc(2), 295: exc(2), 296: exc(2) })).toEqual(["consistent", "contradicted"]);
	});
	it("elements consistent, registers contradicted (first past answers)", async () => {
		expect(await kinds({ 296: exc(2) })).toEqual(["contradicted", "consistent"]);
	});
	it("inconclusive for both when the device answers every address (no image bounds enforced)", async () => {
		expect(await kinds({})).toEqual(["inconclusive", "inconclusive"]);
	});
	it("contradicted when the last register inside returns 02", async () => {
		expect(await kinds({ 275: exc(2), 276: exc(2), 295: exc(2), 296: exc(2) })).toEqual(["contradicted", "contradicted"]);
	});
	it("inconclusive on timeouts, other exceptions and connection errors", async () => {
		expect(await kinds({ 276: timeout, 295: exc(4, "Server Device Failure"), 296: refused })).toEqual(["inconclusive", "inconclusive"]);
		expect(await kinds({ 276: exc(2), 295: timeout, 296: exc(2) })).toEqual(["consistent", "inconclusive"]);
	});
	it("reports every read in order with address, Modicon form, outcome and exception name; tag device", async () => {
		const seen: ReadOptions[] = [];
		const r = await runProbe(plan, fakeAt({ 276: exc(2), 295: timeout, 296: exc(4, "Server Device Failure") }, seen), conn);
		expect(r.evidence).toBe("device");
		expect(r.confirmed).toBe(false);
		expect(seen.map((o) => [o.fn, o.address, o.quantity])).toEqual([[3, 275, 1], [3, 276, 1], [3, 295, 1], [3, 296, 1]]);
		expect(r.reads).toEqual([
			{ role: "lastInside", fn: 3, address: 275, modicon: 400276, outcome: "answered" },
			{ role: "firstPast", fn: 3, address: 276, modicon: 400277, outcome: "exception", exception: { code: 2, name: "Illegal Data Address" } },
			{ role: "lastInside", fn: 3, address: 295, modicon: 400296, outcome: "error", errorKind: "timeout", message: "No response within 100 ms" },
			{ role: "firstPast", fn: 3, address: 296, modicon: 400297, outcome: "exception", exception: { code: 4, name: "Server Device Failure" } },
		]);
		expect(r.allConnectionFailed).toBe(false);
	});
	it("allConnectionFailed only when every read failed to connect", async () => {
		const r = await runProbe(plan, async () => refused, conn);
		expect(r.allConnectionFailed).toBe(true);
		expect(r.interpretations.registers.verdict).toBe("inconclusive");
	});
	it("coinciding interpretations (INT16) run two reads and share the verdict", async () => {
		const p = planProbe({ base: 0, fn: 4, type: "INT16", size: 10 });
		const seen: ReadOptions[] = [];
		const r = await runProbe(p, fakeAt({ 10: exc(2) }, seen), conn);
		expect(seen.map((o) => [o.fn, o.address])).toEqual([[4, 9], [4, 10]]);
		expect(r.interpretations.registers.verdict).toBe("consistent");
		expect(r.interpretations.elements.verdict).toBe("consistent");
		expect(r.distinguishable).toBe(false);
	});
});

/** Local Modbus TCP server: registers 0..limit-1 answer, past the limit exception 02. Records every function code received. */
function server(limit: number) {
	const fns: number[] = [];
	const srv = net.createServer((s) => {
		s.on("data", (b) => {
			const fn = b[7];
			fns.push(fn);
			const addr = b.readUInt16BE(8);
			const qty = b.readUInt16BE(10);
			const pdu = addr + qty > limit ? Buffer.from([fn | 0x80, 2]) : Buffer.concat([Buffer.from([fn, qty * 2]), Buffer.alloc(qty * 2)]);
			const head = Buffer.alloc(7);
			head.writeUInt16BE(b.readUInt16BE(0), 0);
			head.writeUInt16BE(pdu.length + 1, 4);
			head[6] = b[6];
			s.write(Buffer.concat([head, pdu]));
		});
	});
	return new Promise<{ port: number; fns: number[]; close: () => Promise<void> }>((resolve) => {
		srv.listen(0, "127.0.0.1", () => resolve({ port: (srv.address() as net.AddressInfo).port, fns, close: () => new Promise((r) => srv.close(() => r())) }));
	});
}

describe("runProbe against a local Modbus server", () => {
	const probe = async (limit: number) => {
		const s = await server(limit);
		try {
			const p = planProbe({ base: 100, fn: 3, type: "INT32", size: 20 });
			const r = await runProbe(p, readRegisters, { host: "127.0.0.1", port: s.port, unitId: 1, timeoutMs: 1000 });
			return { r, fns: s.fns };
		} finally {
			await s.close();
		}
	};
	it("boundary at 20 registers: the registers interpretation is consistent", async () => {
		const { r, fns } = await probe(120);
		expect([r.interpretations.registers.verdict, r.interpretations.elements.verdict]).toEqual(["consistent", "contradicted"]);
		expect(r.reads.map((x) => x.outcome)).toEqual(["answered", "exception", "exception", "exception"]);
		expect(fns).toEqual([3, 3, 3, 3]);
	});
	it("boundary at 40 registers: the elements interpretation is consistent", async () => {
		const { r, fns } = await probe(140);
		expect([r.interpretations.registers.verdict, r.interpretations.elements.verdict]).toEqual(["contradicted", "consistent"]);
		expect(fns).toEqual([3, 3, 3, 3]);
	});
});
