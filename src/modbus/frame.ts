// Modbus TCP framing (MBAP). Pure, read-only: only FC03 and FC04 exist here.

export type ReadFunction = 3 | 4;
export const MAX_QUANTITY = 125;

export const EXCEPTION_NAMES: Record<number, string> = {
  1: 'Illegal Function',
  2: 'Illegal Data Address',
  3: 'Illegal Data Value',
  4: 'Server Device Failure',
  5: 'Acknowledge',
  6: 'Server Device Busy',
  8: 'Memory Parity Error',
  10: 'Gateway Path Unavailable',
  11: 'Gateway Target Device Failed to Respond',
};

export function exceptionName(code: number): string {
  return EXCEPTION_NAMES[code] ?? `Unknown exception ${code}`;
}

export interface RequestParams {
  transactionId: number;
  unitId: number;
  fn: number;
  /** 0-based protocol address. */
  address: number;
  quantity: number;
}

/** Throws RangeError on any invalid field; function codes other than 3 and 4 are always rejected. */
export function buildReadRequest(p: RequestParams): Buffer {
  if (p.fn !== 3 && p.fn !== 4) throw new RangeError(`Unsupported function code ${p.fn}: only 3 and 4 (read) are allowed`);
  const int = (v: number, min: number, max: number, name: string) => {
    if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${name} must be an integer ${min}..${max}`);
  };
  int(p.transactionId, 0, 0xffff, 'transactionId');
  int(p.unitId, 0, 255, 'unitId');
  int(p.address, 0, 0xffff, 'address');
  int(p.quantity, 1, MAX_QUANTITY, 'quantity');
  const b = Buffer.alloc(12);
  b.writeUInt16BE(p.transactionId, 0);
  b.writeUInt16BE(0, 2);
  b.writeUInt16BE(6, 4);
  b[6] = p.unitId;
  b[7] = p.fn;
  b.writeUInt16BE(p.address, 8);
  b.writeUInt16BE(p.quantity, 10);
  return b;
}

export interface RawFrame {
  transactionId: number;
  protocolId: number;
  unitId: number;
  /** PDU: function code followed by data. */
  pdu: Buffer;
}

/** Reassembles MBAP frames from arbitrary TCP chunks (partial or concatenated). */
export class FrameReassembler {
  private buf: Buffer = Buffer.alloc(0);

  /** Feeds a chunk; returns every complete frame now available. Throws RangeError on an invalid length field. */
  push(chunk: Buffer): RawFrame[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: RawFrame[] = [];
    while (this.buf.length >= 7) {
      const len = this.buf.readUInt16BE(4);
      if (len < 2 || len > 254) {
        this.buf = Buffer.alloc(0);
        throw new RangeError(`Invalid MBAP length ${len}`);
      }
      if (this.buf.length < 6 + len) break;
      out.push({
        transactionId: this.buf.readUInt16BE(0),
        protocolId: this.buf.readUInt16BE(2),
        unitId: this.buf[6],
        pdu: Buffer.from(this.buf.subarray(7, 6 + len)),
      });
      this.buf = this.buf.subarray(6 + len);
    }
    return out;
  }
}

export type ParsedResponse =
  | { ok: true; registers: number[] }
  | { ok: false; kind: 'exception'; code: number; name: string }
  | { ok: false; kind: 'malformed'; message: string };

export interface Expectation {
  transactionId: number;
  unitId: number;
  fn: number;
  quantity: number;
}

export function parseResponse(frame: RawFrame, exp: Expectation): ParsedResponse {
  const bad = (message: string): ParsedResponse => ({ ok: false, kind: 'malformed', message });
  if (frame.protocolId !== 0) return bad(`protocol id ${frame.protocolId} is not 0`);
  if (frame.transactionId !== exp.transactionId) return bad(`transaction id ${frame.transactionId} does not match ${exp.transactionId}`);
  if (frame.unitId !== exp.unitId) return bad(`unit id ${frame.unitId} does not match ${exp.unitId}`);
  if (frame.pdu.length < 2) return bad('PDU too short');
  const fn = frame.pdu[0];
  if (fn === (exp.fn | 0x80)) {
    if (frame.pdu.length !== 2) return bad('exception PDU must be 2 bytes');
    const code = frame.pdu[1];
    return { ok: false, kind: 'exception', code, name: exceptionName(code) };
  }
  if (fn !== exp.fn) return bad(`function ${fn} does not match ${exp.fn}`);
  const count = frame.pdu[1];
  if (count !== exp.quantity * 2) return bad(`byte count ${count} does not match ${exp.quantity * 2}`);
  if (frame.pdu.length !== 2 + count) return bad(`PDU carries ${frame.pdu.length - 2} data bytes, byte count says ${count}`);
  const registers: number[] = [];
  for (let i = 0; i < exp.quantity; i++) registers.push(frame.pdu.readUInt16BE(2 + i * 2));
  return { ok: true, registers };
}
