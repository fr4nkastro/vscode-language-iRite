import * as net from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import * as client from '../../src/modbus/client';
import { readRegisters } from '../../src/modbus/client';

let server: net.Server | undefined;
afterEach(async () => {
  if (server) await new Promise((r) => server!.close(r));
  server = undefined;
});

function serve(handler: (req: Buffer, sock: net.Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    server = net.createServer((s) => s.on('data', (d) => handler(d, s)));
    server.listen(0, '127.0.0.1', () => resolve((server!.address() as net.AddressInfo).port));
  });
}
const reply = (req: Buffer, pdu: number[]) => {
  const b = Buffer.alloc(7 + pdu.length);
  req.copy(b, 0, 0, 2); b.writeUInt16BE(pdu.length + 1, 4); b[6] = req[6];
  pdu.forEach((v, i) => (b[7 + i] = v));
  return b;
};
const base = { host: '127.0.0.1', fn: 3 as const, address: 256, quantity: 2, timeoutMs: 1000 };

describe('readRegisters', () => {
  it('reads registers and sends the right request', async () => {
    let seen: Buffer | undefined;
    const port = await serve((req, s) => { seen = req; s.write(reply(req, [3, 4, 0, 1, 0xff, 0xfe])); });
    const r = await readRegisters({ ...base, port, unitId: 9 });
    expect(r).toEqual({ ok: true, registers: [1, 0xfffe] });
    expect([...seen!.subarray(6)]).toEqual([9, 3, 1, 0, 0, 2]);
  });
  it('handles chunked response', async () => {
    const port = await serve((req, s) => {
      const b = reply(req, [3, 4, 0, 1, 0, 2]);
      s.write(b.subarray(0, 4));
      setTimeout(() => s.write(b.subarray(4, 9)), 20);
      setTimeout(() => s.write(b.subarray(9)), 40);
    });
    expect(await readRegisters({ ...base, port })).toEqual({ ok: true, registers: [1, 2] });
  });
  it('returns exception errors', async () => {
    const port = await serve((req, s) => s.write(reply(req, [0x83, 2])));
    const r = await readRegisters({ ...base, port });
    expect(r).toEqual({ ok: false, error: { kind: 'exception', code: 2, name: 'Illegal Data Address', message: 'Modbus exception 2: Illegal Data Address' } });
  });
  it('times out', async () => {
    const port = await serve(() => undefined);
    const r = await readRegisters({ ...base, port, timeoutMs: 100 });
    expect(r).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });
  it('reports malformed (wrong byte count)', async () => {
    const port = await serve((req, s) => s.write(reply(req, [3, 2, 0, 1])));
    expect(await readRegisters({ ...base, port })).toMatchObject({ ok: false, error: { kind: 'malformed' } });
  });
  it('reports connection refused', async () => {
    const port = await serve(() => undefined);
    await new Promise((r) => server!.close(r));
    server = undefined;
    expect(await readRegisters({ ...base, port })).toMatchObject({ ok: false, error: { kind: 'connection', code: 'ECONNREFUSED' } });
  });
  it('reports connection closed early', async () => {
    const port = await serve((_r, s) => s.destroy());
    expect(await readRegisters({ ...base, port })).toMatchObject({ ok: false, error: { kind: 'connection' } });
  });
  it('rejects invalid params without connecting', async () => {
    expect(await readRegisters({ ...base, port: 1, quantity: 200 })).toMatchObject({ ok: false, error: { kind: 'invalid' } });
    expect(await readRegisters({ ...base, port: 1, fn: 6 as never })).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });
  it('exposes no write API', () => {
    expect(Object.keys(client).sort()).toEqual(['readRegisters']);
  });
});
