// Read-only Modbus TCP client (FC03/FC04) on Node `net`. One connection per call, no retries.
// There is intentionally no write function (user decision: read only).
import * as net from 'net';
import { buildReadRequest, FrameReassembler, parseResponse, type ReadFunction } from './frame';

export interface ReadOptions {
  host: string;
  port?: number;
  unitId?: number;
  fn: ReadFunction;
  /** 0-based protocol address. */
  address: number;
  quantity: number;
  timeoutMs: number;
}

export type ModbusError =
  | { kind: 'timeout'; message: string }
  | { kind: 'connection'; message: string; code?: string }
  | { kind: 'exception'; message: string; code: number; name: string }
  | { kind: 'malformed'; message: string }
  | { kind: 'invalid'; message: string };

export type ReadResult = { ok: true; registers: number[] } | { ok: false; error: ModbusError };

export function readRegisters(o: ReadOptions): Promise<ReadResult> {
  const unitId = o.unitId ?? 1;
  const port = o.port ?? 502;
  const transactionId = Math.floor(Math.random() * 0x10000);
  let request: Buffer;
  try {
    request = buildReadRequest({ transactionId, unitId, fn: o.fn, address: o.address, quantity: o.quantity });
  } catch (e) {
    return Promise.resolve({ ok: false, error: { kind: 'invalid', message: (e as Error).message } });
  }
  return new Promise<ReadResult>((resolve) => {
    const socket = new net.Socket();
    const reasm = new FrameReassembler();
    let done = false;
    const finish = (r: ReadResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const fail = (error: ModbusError) => finish({ ok: false, error });
    const timer = setTimeout(() => fail({ kind: 'timeout', message: `No response within ${o.timeoutMs} ms` }), o.timeoutMs);
    socket.on('error', (e: NodeJS.ErrnoException) => fail({ kind: 'connection', message: e.message, code: e.code }));
    socket.on('close', () => fail({ kind: 'connection', message: 'Connection closed before a complete response' }));
    socket.on('connect', () => socket.write(request));
    socket.on('data', (chunk) => {
      let frames;
      try {
        frames = reasm.push(chunk);
      } catch (e) {
        return fail({ kind: 'malformed', message: (e as Error).message });
      }
      if (frames.length === 0) return;
      const r = parseResponse(frames[0], { transactionId, unitId, fn: o.fn, quantity: o.quantity });
      if (r.ok) finish({ ok: true, registers: r.registers });
      else if (r.kind === 'exception') fail({ kind: 'exception', code: r.code, name: r.name, message: `Modbus exception ${r.code}: ${r.name}` });
      else fail({ kind: 'malformed', message: r.message });
    });
    socket.connect(port, o.host);
  });
}
