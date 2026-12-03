// Read-only probe of the unit of `FB.INPUT.SIZE` / `FB.OUTPUT.SIZE` (issue #28, S5). Pure: the Modbus reader is injected.
// It plans at most four reads of ONE register (FC03/FC04 only, nothing else exists in this module) around the end of the
// image under each interpretation of the size (`registers`: size 16-bit registers; `elements`: size elements of the card
// type) and classifies each interpretation by what the device answers. The result is evidence `device`; it is never a
// confirmed fact and nothing is persisted here.
import type { ReadOptions, ReadResult } from './client';
import { toModicon } from './decode';
import { exceptionName } from './frame';
import type { ReadFunction } from './frame';

/** Card element types of `FB.INPUT.TYPE` / `FB.OUTPUT.TYPE` (docs/rev-format.md "Size rules per data type"). */
export const PROBE_TYPES = ['INT16', 'UINT16', 'INT32', 'UINT32', 'UINT64', 'INT8', 'UINT8', 'CHAR', 'BOOL'] as const;
export type ProbeType = (typeof PROBE_TYPES)[number];

const REGS: Record<string, number> = { INT16: 1, UINT16: 1, INT32: 2, UINT32: 2, UINT64: 4 };

/** 16-bit registers per element; undefined for INT8/UINT8/CHAR (1 byte) and BOOL (1 bit): less than one register, unsupported. */
export function registersPerElement(type: string): number | undefined {
  return REGS[type];
}

export class ProbeError extends Error {}

export interface ProbeInput {
  /** 0-based protocol address of the image start. */
  base: number;
  fn: ReadFunction;
  type: ProbeType;
  /** The raw `FB.*.SIZE`. */
  size: number;
}

export type Interpretation = 'registers' | 'elements';

export interface InterpretationPlan {
  /** Register count of the image under this interpretation. */
  registers: number;
  lastInside: number;
  firstPast: number;
}

export interface PlannedRead {
  role: 'lastInside' | 'firstPast';
  fn: ReadFunction;
  /** 0-based protocol address. */
  address: number;
}

export interface ProbePlan {
  input: ProbeInput;
  regsPerElement: number;
  interpretations: Record<Interpretation, InterpretationPlan>;
  /** Distinct reads in execution order (2 when both interpretations coincide, else 4). */
  reads: PlannedRead[];
}

export function planProbe(input: ProbeInput): ProbePlan {
  const { base, fn, type, size } = input;
  if (fn !== 3 && fn !== 4) throw new ProbeError('fn must be 3 or 4 (read only)');
  if (!Number.isInteger(base) || base < 0 || base > 0xffff) throw new ProbeError('base must be an integer from 0 to 65535');
  if (!Number.isInteger(size) || size < 1 || size > 65535) throw new ProbeError('size must be an integer from 1 to 65535');
  const regsPerElement = registersPerElement(type);
  if (regsPerElement === undefined) throw new ProbeError(`type ${type} is not supported by the probe: an element is less than one 16-bit register`);
  const make = (registers: number): InterpretationPlan => {
    const firstPast = base + registers;
    if (firstPast > 0xffff) throw new ProbeError(`probe address ${firstPast} is beyond 65535`);
    return { registers, lastInside: firstPast - 1, firstPast };
  };
  const interpretations = { registers: make(size), elements: make(size * regsPerElement) };
  const reads: PlannedRead[] = [];
  const add = (role: PlannedRead['role'], address: number) => {
    if (!reads.some((r) => r.role === role && r.address === address)) reads.push({ role, fn, address });
  };
  for (const k of ['registers', 'elements'] as const) {
    add('lastInside', interpretations[k].lastInside);
    add('firstPast', interpretations[k].firstPast);
  }
  return { input, regsPerElement, interpretations, reads };
}

export interface ProbeConnection {
  host: string;
  port?: number;
  unitId?: number;
  timeoutMs: number;
}

export type ProbeReader = (o: ReadOptions) => Promise<ReadResult>;

export interface ProbeReadResult {
  role: PlannedRead['role'];
  fn: ReadFunction;
  address: number;
  modicon: number;
  outcome: 'answered' | 'exception' | 'error';
  exception?: { code: number; name: string };
  errorKind?: string;
  message?: string;
}

export type Verdict = 'consistent' | 'contradicted' | 'inconclusive';

export interface InterpretationResult extends InterpretationPlan {
  verdict: Verdict;
}

export interface ProbeResult {
  evidence: 'device';
  /** Always false: a probe result is never a confirmed fact. */
  confirmed: false;
  reads: ProbeReadResult[];
  interpretations: Record<Interpretation, InterpretationResult>;
  /** False when `registers` and `elements` are the same range (element is one register), so the probe cannot tell them apart. */
  distinguishable: boolean;
  /** Every read failed with a connection error. */
  allConnectionFailed: boolean;
  /** Set when every read answered: the device does not reject addresses past either end, so it may not enforce the image size. */
  note?: string;
}

const isIllegalAddress = (r: ProbeReadResult): boolean => r.outcome === 'exception' && r.exception?.code === 2;

function classify(last: ProbeReadResult, past: ProbeReadResult): Verdict {
  if (isIllegalAddress(last) || past.outcome === 'answered') return 'contradicted';
  if (last.outcome === 'answered' && isIllegalAddress(past)) return 'consistent';
  return 'inconclusive';
}

export async function runProbe(plan: ProbePlan, read: ProbeReader, conn: ProbeConnection): Promise<ProbeResult> {
  const reads: ProbeReadResult[] = [];
  for (const p of plan.reads) {
    const res = await read({ host: conn.host, port: conn.port, unitId: conn.unitId, timeoutMs: conn.timeoutMs, fn: p.fn, address: p.address, quantity: 1 });
    const base = { role: p.role, fn: p.fn, address: p.address, modicon: toModicon(p.fn === 3 ? 'holding' : 'input', p.address) };
    if (res.ok) reads.push({ ...base, outcome: 'answered' });
    else if (res.error.kind === 'exception') reads.push({ ...base, outcome: 'exception', exception: { code: res.error.code, name: res.error.name || exceptionName(res.error.code) } });
    else reads.push({ ...base, outcome: 'error', errorKind: res.error.kind, message: res.error.message });
  }
  const find = (role: PlannedRead['role'], address: number) => reads.find((r) => r.role === role && r.address === address) as ProbeReadResult;
  // A device that answers every address (no exception anywhere) gives no evidence about the image end.
  const noBounds = reads.length > 0 && reads.every((r) => r.outcome === 'answered');
  const result = (k: Interpretation): InterpretationResult => {
    const i = plan.interpretations[k];
    return { ...i, verdict: noBounds ? 'inconclusive' : classify(find('lastInside', i.lastInside), find('firstPast', i.firstPast)) };
  };
  return {
    evidence: 'device',
    confirmed: false,
    reads,
    interpretations: { registers: result('registers'), elements: result('elements') },
    distinguishable: plan.interpretations.registers.registers !== plan.interpretations.elements.registers,
    allConnectionFailed: reads.length > 0 && reads.every((r) => r.errorKind === 'connection'),
    ...(noBounds ? { note: 'The device answered every address, also past both ends: it may not enforce the image size, so the probe cannot tell the unit.' } : {}),
  };
}
