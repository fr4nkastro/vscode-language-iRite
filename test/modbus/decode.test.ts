import { describe, expect, it } from 'vitest';
import { decodeAll, decodeValue, fromModicon, toModicon } from '../../src/modbus/decode';

describe('decodeValue', () => {
  it('int16/uint16', () => {
    expect(decodeValue([0xffff], 0, 'int16')).toBe(-1);
    expect(decodeValue([0xffff], 0, 'uint16')).toBe(65535);
    expect(decodeValue([0x0001], 0, 'int16', 'Byte')).toBe(256);
  });
  it('sentinel -1 read as u32 is 4294967295', () => {
    expect(decodeValue([0xffff, 0xffff], 0, 'uint32', 'Byte')).toBe(4294967295);
    expect(decodeValue([0xffff, 0xffff], 0, 'int32', 'Byte')).toBe(-1);
  });
  it('value 1 with wrong swap gives the field symptoms', () => {
    expect(decodeValue([0x0000, 0x0100], 0, 'int32', 'Byte')).toBe(1);
    expect(decodeValue([0x0000, 0x0100], 0, 'int32', 'None')).toBe(256);
    expect(decodeValue([0x0100, 0x0000], 0, 'int32', 'Byte')).toBe(65536);
    expect(decodeValue([0x0100, 0x0000], 0, 'int32', 'Both')).toBe(1);
    expect(decodeValue([0x0001, 0x0000], 0, 'int32', 'Word')).toBe(1);
    expect(decodeValue([0x0000, 0x0001], 0, 'int32', 'None')).toBe(1);
  });
  it('real32', () => {
    expect(decodeValue([0x3fc0, 0x0000], 0, 'real32')).toBe(1.5);
    expect(decodeValue([0x0000, 0x3fc0], 0, 'real32', 'Word')).toBe(1.5);
    expect(decodeValue([0xc03f, 0x0000], 0, 'real32', 'Byte')).toBe(1.5);
    expect(decodeValue([0x0000, 0xc03f], 0, 'real32', 'Both')).toBe(1.5);
  });
  it('offset and range errors', () => {
    expect(decodeValue([9, 0, 7], 1, 'int32')).toBe(7);
    expect(() => decodeValue([1], 0, 'int32')).toThrow(RangeError);
  });
  it('decodeAll', () => {
    expect(decodeAll([0, 1, 0, 2, 5], 'int32')).toEqual([1, 2]);
  });
});

describe('Modicon addresses', () => {
  it('400257 <-> holding 256', () => {
    expect(fromModicon(400257)).toEqual({ kind: 'holding', fn: 3, address: 256 });
    expect(toModicon('holding', 256)).toBe(400257);
  });
  it('input registers and 5-digit', () => {
    expect(fromModicon(300001)).toEqual({ kind: 'input', fn: 4, address: 0 });
    expect(fromModicon(40001).address).toBe(0);
    expect(toModicon('input', 9)).toBe(300010);
  });
  it('rejects non register ranges', () => {
    expect(() => fromModicon(100001)).toThrow(RangeError);
    expect(() => fromModicon(400000)).toThrow(RangeError);
    expect(() => toModicon('holding', -1)).toThrow(RangeError);
  });
});
