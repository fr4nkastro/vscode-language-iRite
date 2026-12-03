// Register decoding and Modicon address helpers. Pure.

export type DataType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'real32';
/** Revolution "Data Swap" names. */
export type SwapMode = 'None' | 'Byte' | 'Word' | 'Both';

export const REGISTERS_PER_TYPE: Record<DataType, number> = { int16: 1, uint16: 1, int32: 2, uint32: 2, real32: 2 };

/*
 * SWAP CONVENTION (single place; adjust here if T1 research disagrees).
 * Input registers are uint16 as received (each register big-endian on the wire, first register = lowest address).
 *  - None: 32-bit value = (r0 << 16) | r1 (first register is the high word), each word as is.
 *  - Byte: the two bytes inside each 16-bit register are swapped (0x0001 -> 0x0100), word order as None.
 *    Field evidence: int32 value 1 read as 256 means the byte swap is wrong.
 *  - Word: the two registers of a 32-bit value are exchanged (r1 is the high word), bytes as is.
 *    Field evidence: 65536 instead of 1 means the words are inverted.
 *  - Both: Byte and Word together.
 * For 16-bit types only the byte swap applies (Byte/Both).
 */
function swapBytes16(r: number): number {
  return ((r & 0xff) << 8) | (r >> 8);
}

/** Applies the swap to a group of registers (1 or 2) and returns a big-endian Buffer of the logical value. */
function logicalBytes(regs: number[], swap: SwapMode): Buffer {
  const byteSwap = swap === 'Byte' || swap === 'Both';
  const wordSwap = swap === 'Word' || swap === 'Both';
  let words = regs.map((r) => (byteSwap ? swapBytes16(r & 0xffff) : r & 0xffff));
  if (wordSwap && words.length === 2) words = [words[1], words[0]];
  const b = Buffer.alloc(words.length * 2);
  words.forEach((w, i) => b.writeUInt16BE(w, i * 2));
  return b;
}

/** Decodes the value starting at `index` of `regs`. Throws RangeError when registers are missing. */
export function decodeValue(regs: number[], index: number, type: DataType, swap: SwapMode = 'None'): number {
  const n = REGISTERS_PER_TYPE[type];
  if (!Number.isInteger(index) || index < 0 || index + n > regs.length) {
    throw new RangeError(`Need ${n} register(s) at index ${index}, have ${regs.length}`);
  }
  const b = logicalBytes(regs.slice(index, index + n), swap);
  switch (type) {
    case 'int16': return b.readInt16BE(0);
    case 'uint16': return b.readUInt16BE(0);
    case 'int32': return b.readInt32BE(0);
    case 'uint32': return b.readUInt32BE(0);
    case 'real32': return b.readFloatBE(0);
  }
}

/** Decodes consecutive values of one type from the whole array (a trailing odd register is ignored for 32-bit). */
export function decodeAll(regs: number[], type: DataType, swap: SwapMode = 'None'): number[] {
  const n = REGISTERS_PER_TYPE[type];
  const out: number[] = [];
  for (let i = 0; i + n <= regs.length; i += n) out.push(decodeValue(regs, i, type, swap));
  return out;
}

export type RegisterKind = 'holding' | 'input';

export interface ModiconAddress {
  kind: RegisterKind;
  fn: 3 | 4;
  /** 0-based protocol address. */
  address: number;
}

/** 400257 -> holding, protocol 256; 300001 -> input, protocol 0. Accepts 5 or 6 digits (40001 / 400001). */
export function fromModicon(n: number): ModiconAddress {
  if (!Number.isInteger(n)) throw new RangeError('Modicon address must be an integer');
  let kind: RegisterKind;
  let base: number;
  if (n >= 400001 && n <= 465536) { kind = 'holding'; base = 400000; }
  else if (n >= 300001 && n <= 365536) { kind = 'input'; base = 300000; }
  else if (n >= 40001 && n <= 49999) { kind = 'holding'; base = 40000; }
  else if (n >= 30001 && n <= 39999) { kind = 'input'; base = 30000; }
  else throw new RangeError(`Not a 3xxxxx/4xxxxx Modicon register address: ${n}`);
  return { kind, fn: kind === 'holding' ? 3 : 4, address: n - base - 1 };
}

/** Inverse of fromModicon, always 6-digit notation. */
export function toModicon(kind: RegisterKind, address: number): number {
  if (!Number.isInteger(address) || address < 0 || address > 0xffff) throw new RangeError('address must be 0..65535');
  return (kind === 'holding' ? 400000 : 300000) + address + 1;
}
