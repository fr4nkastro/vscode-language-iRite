import { describe, expect, it } from 'vitest';
import { buildReadRequest, FrameReassembler, parseResponse, exceptionName } from '../../src/modbus/frame';

const resp = (tid: number, unit: number, pdu: number[]) => {
  const b = Buffer.alloc(7 + pdu.length);
  b.writeUInt16BE(tid, 0); b.writeUInt16BE(0, 2); b.writeUInt16BE(pdu.length + 1, 4); b[6] = unit;
  pdu.forEach((v, i) => (b[7 + i] = v));
  return b;
};

describe('buildReadRequest', () => {
  it('builds FC03', () => {
    expect([...buildReadRequest({ transactionId: 0x1234, unitId: 1, fn: 3, address: 256, quantity: 20 })])
      .toEqual([0x12, 0x34, 0, 0, 0, 6, 1, 3, 0x01, 0x00, 0, 20]);
  });
  it('builds FC04', () => {
    expect(buildReadRequest({ transactionId: 1, unitId: 7, fn: 4, address: 0, quantity: 125 })[7]).toBe(4);
  });
  it('rejects every function code other than 3 and 4', () => {
    for (let fn = 0; fn < 256; fn++) {
      if (fn === 3 || fn === 4) continue;
      expect(() => buildReadRequest({ transactionId: 1, unitId: 1, fn, address: 0, quantity: 1 })).toThrow(/only 3 and 4/);
    }
  });
  it('rejects bad quantity/address/unit', () => {
    const ok = { transactionId: 1, unitId: 1, fn: 3, address: 0, quantity: 1 };
    expect(() => buildReadRequest({ ...ok, quantity: 0 })).toThrow(RangeError);
    expect(() => buildReadRequest({ ...ok, quantity: 126 })).toThrow(RangeError);
    expect(() => buildReadRequest({ ...ok, address: 65536 })).toThrow(RangeError);
    expect(() => buildReadRequest({ ...ok, unitId: 256 })).toThrow(RangeError);
  });
});

describe('parseResponse', () => {
  const exp = { transactionId: 5, unitId: 1, fn: 3, quantity: 2 };
  const one = (b: Buffer) => new FrameReassembler().push(b)[0];
  it('parses registers', () => {
    expect(parseResponse(one(resp(5, 1, [3, 4, 0, 1, 0xff, 0xfe])), exp)).toEqual({ ok: true, registers: [1, 0xfffe] });
  });
  it('parses exceptions with names', () => {
    expect(parseResponse(one(resp(5, 1, [0x83, 2])), exp)).toEqual({ ok: false, kind: 'exception', code: 2, name: 'Illegal Data Address' });
    expect(exceptionName(99)).toMatch(/Unknown/);
  });
  it('flags mismatches as malformed', () => {
    expect(parseResponse(one(resp(6, 1, [3, 4, 0, 1, 0, 2])), exp)).toMatchObject({ kind: 'malformed' });
    expect(parseResponse(one(resp(5, 2, [3, 4, 0, 1, 0, 2])), exp)).toMatchObject({ kind: 'malformed' });
    expect(parseResponse(one(resp(5, 1, [4, 4, 0, 1, 0, 2])), exp)).toMatchObject({ kind: 'malformed' });
    expect(parseResponse(one(resp(5, 1, [3, 2, 0, 1])), exp)).toMatchObject({ kind: 'malformed' });
    expect(parseResponse(one(resp(5, 1, [3, 6, 0, 1, 0, 2])), exp)).toMatchObject({ kind: 'malformed' });
  });
});

describe('FrameReassembler', () => {
  it('handles partial chunks', () => {
    const r = new FrameReassembler();
    const b = resp(1, 1, [3, 2, 0, 9]);
    expect(r.push(b.subarray(0, 3))).toEqual([]);
    expect(r.push(b.subarray(3, 8))).toEqual([]);
    expect(r.push(b.subarray(8))).toHaveLength(1);
  });
  it('splits concatenated frames', () => {
    const r = new FrameReassembler();
    const f = r.push(Buffer.concat([resp(1, 1, [3, 2, 0, 9]), resp(2, 1, [0x83, 2]), resp(3, 1, [3, 2, 0, 1]).subarray(0, 9)]));
    expect(f.map((x) => x.transactionId)).toEqual([1, 2]);
    expect(r.push(resp(3, 1, [3, 2, 0, 1]).subarray(9))[0].transactionId).toBe(3);
  });
  it('throws on invalid length', () => {
    expect(() => new FrameReassembler().push(Buffer.from([0, 1, 0, 0, 0xff, 0xff, 1]))).toThrow(RangeError);
  });
});
