/** HTML of a size-unit probe result (issue #28 S5). Pure; everything escaped. The result is evidence `device`, never persisted. */
import type { Interpretation, ProbeReadResult, ProbeResult, Verdict } from '../modbus/probe';
import { esc } from './live';

export type ProbeState =
	| { kind: 'error'; message: string }
	| { kind: 'result'; side: 'input' | 'output'; result: ProbeResult };

const VERDICT_TEXT: Record<Verdict, string> = {
	consistent: 'consistent: the last register inside answered and the first past it returned Illegal Data Address',
	contradicted: 'contradicted: the device answers past the end, or refuses the last register inside',
	inconclusive: 'inconclusive: the reads did not show a clear boundary',
};

function outcome(r: ProbeReadResult): string {
	if (r.outcome === 'answered') return 'answered';
	if (r.outcome === 'exception') return `exception ${r.exception?.code} (${esc(r.exception?.name ?? '')})`;
	return `<span class="err">${esc(r.errorKind ?? 'error')}: ${esc(r.message ?? '')}</span>`;
}

const LABEL: Record<Interpretation, string> = { elements: 'as elements', registers: 'as registers' };

export function renderProbe(s: ProbeState): string {
	if (s.kind === 'error') return `<p class="err" role="alert">${esc(s.message)}</p>`;
	const r = s.result;
	const reads = r.reads.map(x => `<tr><td>${x.role === 'lastInside' ? 'last inside' : 'first past'}</td><td>${x.address}</td><td>${x.modicon}</td><td>FC0${x.fn}</td><td>${outcome(x)}</td></tr>`).join('');
	const verdicts = (['elements', 'registers'] as const).map(k => {
		const i = r.interpretations[k];
		return `<tr class="verdict ${i.verdict}"><td>${LABEL[k]}</td><td>${i.registers}</td><td>${i.lastInside}</td><td>${i.firstPast}</td><td>${esc(VERDICT_TEXT[i.verdict])}</td></tr>`;
	}).join('');
	const notes = [
		r.allConnectionFailed ? '<p class="err">The probe could not connect to the device: every read failed, so both readings stay inconclusive.</p>' : '',
		r.note ? `<p class="warn">${esc(r.note)}</p>` : '',
		r.distinguishable ? '' : '<p class="warn">Both readings cover the same registers (one register per element): the probe cannot tell them apart.</p>',
	].join('');
	return `<p class="muted">Probe of the ${esc(s.side)} size: evidence: device (read only, FC03/FC04). Not saved anywhere; the card setting is unchanged and the unit stays unconfirmed.</p>${notes}
<table><thead><tr><th>Read</th><th>Address (0-based)</th><th>Modicon</th><th>Function</th><th>Outcome</th></tr></thead><tbody>${reads}</tbody></table>
<table><thead><tr><th>Reading</th><th>Registers</th><th>Last inside</th><th>First past</th><th>Verdict</th></tr></thead><tbody>${verdicts}</tbody></table>`;
}
