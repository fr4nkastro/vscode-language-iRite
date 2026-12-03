/** HTML of the Fieldbus Suite panel (S1 card, S2/S3 map, S4 live read only). Pure; CSP with nonce, no external resources. */
import type { FieldbusEntry, FieldbusMessage, FieldbusPortMap, SizeReadingCheck } from '../fieldbus';
import { PROBE_TYPES, registersPerElement } from '../modbus/probe';
import type { CardView, FieldbusView, FieldView } from './model';
import { esc } from './live';
import { POLL_MIN_MS } from './messages';
import { REV_PICKER_SCRIPT } from './revPicker';

export interface FieldbusHtmlOptions {
	nonce: string;
	cspSource: string;
	title?: string;
	/** Why a card cannot be added (no single writable .rev); the add control is replaced by this text. */
	addCardBlocked?: string;
	/** `renderRevPicker(...)` markup: the active-.rev dropdown shown at the top. */
	revPicker?: string;
}

const UNVERIFIED = 'Saving edits the .rev (backup first, ConfigHash recomputed) and is unverified in Revolution and on a 1280: open the file in Revolution and test on an indicator before relying on it.';

function fieldRow(f: FieldView): string {
	const range = f.kind === 'int' ? `${f.min}..${f.max}` : f.kind === 'string' ? `length ${f.min}..${f.max}` : (f.enum ?? []).join(' | ');
	let control: string;
	if (!f.editable) {
		control = `<span class="ro">${esc(f.value) || '&nbsp;'}</span>`;
	} else if (f.kind === 'list') {
		control = `<select data-key="${esc(f.key)}" data-orig="${esc(f.value)}" disabled>${(f.enum ?? []).map(o => `<option value="${esc(o)}"${o === f.value ? ' selected' : ''}>${esc(o)}</option>`).join('')}${(f.enum ?? []).includes(f.value) ? '' : `<option value="${esc(f.value)}" selected>${esc(f.value)} (not in enum)</option>`}</select>`;
	} else {
		control = `<input type="text" data-key="${esc(f.key)}" data-orig="${esc(f.value)}" value="${esc(f.value)}" disabled>`;
	}
	const note = f.editable ? '' : f.present ? ' (read-only)' : ' (read-only, line absent)';
	return `<tr class="${f.editable ? '' : 'greyed'}"><td><code>${esc(f.key)}</code></td><td>${control}</td><td class="muted">${esc(range)}${note}</td></tr>`;
}

/** `file:line` link handled by the webview script (opens the source). */
function locLink(l: { file: string; line: number } | undefined): string {
	return l?.file ? `<a href="#" data-file="${esc(l.file)}" data-line="${l.line}">${esc(l.file.split(/[\\/]/).pop())}:${l.line}</a>` : '';
}

const GROUPS: { severity: FieldbusMessage['severity']; title: string; cls: string }[] = [
	{ severity: 'warning', title: 'Warnings', cls: 'warn' },
	{ severity: 'info', title: 'Info', cls: 'info' },
];

/** Messages grouped by severity (warnings first), with clickable locations. `extraInfo` is trusted, already escaped HTML. */
function messagesHtml(messages: FieldbusMessage[], extraInfo: string[] = []): string {
	return GROUPS.map(g => {
		const items = messages.filter(m => m.severity === g.severity).map(m => `<li>${m.location ? `${locLink(m.location)}: ` : ''}${esc(m.text)}</li>`);
		if (g.severity === 'info') items.push(...extraInfo.map(x => `<li>${x}</li>`));
		return items.length ? `<div class="msgs ${g.cls}"><h4>${g.title}</h4><ul>${items.join('')}</ul></div>` : '';
	}).join('');
}

const checkText = (c: SizeReadingCheck): string => (c.status === 'fits' ? 'fits exactly' : c.status === 'spare' ? `${c.spareRegisters} spare` : `overflow by ${-c.spareRegisters}`);

/** Per side: stored type/size, both readings and each reading against the inferred span. Chooses neither. */
function sizeSection(v: FieldbusView): string {
	if (!v.sizeInterpretations.length) return '';
	const tables = v.sizeInterpretations.map(it => {
		const cmp = v.sizeVsMap.find(c => c.side === it.side);
		const cell = (c: SizeReadingCheck | undefined) => (c ? `${c.capacityRegisters} registers: ${esc(checkText(c))}` : '<span class="muted">no inferred map for this side</span>');
		const id = it.side === 'input' ? 'sizeInput' : 'sizeOutput';
		return `<table id="${id}"><caption>${it.side === 'input' ? 'Input' : 'Output'} size${cmp ? ` (inferred image span ${cmp.span.slots} slots = ${cmp.span.registers} registers)` : ''}</caption><thead><tr><th>Reading</th><th>Elements</th><th>Registers</th><th>Against the inferred map</th></tr></thead><tbody>
<tr><td>Stored</td><td colspan="3"><code>${esc(it.type)}</code>, size ${it.size}</td></tr>
<tr><td>as elements</td><td>${it.asElements.elements} elements</td><td>${it.asElements.registers} registers</td><td>${cell(cmp?.asElements)}</td></tr>
<tr><td>as registers</td><td>${esc(it.asRegisters.elements)} elements</td><td>${it.asRegisters.registers} registers</td><td>${cell(cmp?.asRegisters)}</td></tr></tbody></table>`;
	}).join('');
	return `<div id="sizes"><h3>Size</h3>${tables}<p class="muted">The unit of FB.*.SIZE is unconfirmed: both readings are shown and neither is chosen. The card setting is unchanged. Use "Probe size unit" in the live section to gather evidence from the device.</p></div>`;
}

const ADD_NOTE = 'Adds the card as Revolution does: the chosen slot of HARDWARE is set to Fieldbus (8) and the whole default FB.* block of this file is written. It asks for confirmation, backs up the .rev and recomputes ConfigHash. Unverified in Revolution and on a 1280: open the file in Revolution and test on an indicator.';

/** Free-slot selector + Add button (only slots whose HARDWARE code is 0); explanations when none or blocked. */
function addCardControl(v: FieldbusView, o: FieldbusHtmlOptions): string {
	if (o.addCardBlocked) {
		return `<p class="warn">Adding a card is unavailable: ${esc(o.addCardBlocked)}.</p>`;
	}
	if (v.freeSlots.length === 0) {
		return '<p class="warn">No free option slot: every slot of HARDWARE already holds a card, or the .rev has no HARDWARE line with six slots. A card cannot be added.</p>';
	}
	const opts = v.freeSlots.map(s => `<option value="${s}">Slot ${s}</option>`).join('');
	return `<div id="addCardBox"><p><label>Free option slot <select id="addSlot">${opts}</select></label> <button id="addCard">Add fieldbus card</button></p><p class="muted">${esc(ADD_NOTE)}</p><div id="addMsg" role="status"></div></div>`;
}

function cardSection(v: FieldbusView, o: FieldbusHtmlOptions): string {
	if (!v.selected) {
		return `<section id="card"><h2>Card configuration</h2><p>This .rev has no FB lines: Revolution writes no <code>FB.*</code> lines until a fieldbus card is configured (the slot in <code>HARDWARE</code> set to Fieldbus). Add one to configure it here.</p>${addCardControl(v, o)}</section>`;
	}
	const c: CardView = v.selected;
	const slots = v.cards.map(x => `<option value="${x.slot}"${x.slot === c.slot ? ' selected' : ''}>Slot ${x.slot} (${esc(x.keySet)})</option>`).join('');
	return `<section id="card"><h2>Card configuration</h2>
<p><label>Slot <select id="slotSelect">${slots}</select></label> <label><input type="checkbox" id="editToggle"> Edit</label> <button id="apply" disabled>Apply</button> <button id="save" disabled>Save</button></p>
<p class="warn">${esc(UNVERIFIED)}</p>
<div id="editMsg" role="status"></div>
${messagesHtml(v.cardMessages.length ? v.cardMessages : v.configWarnings.map(text => ({ severity: 'warning' as const, code: 'config', text })))}${sizeSection(v)}
<table><thead><tr><th>Key</th><th>Value</th><th>Range</th></tr></thead><tbody>${c.fields.map(fieldRow).join('')}${c.unknownKeys.map(k => `<tr class="greyed"><td><code>${esc(k.key)}</code></td><td><span class="ro">${esc(k.value)}</span></td><td class="muted">unknown key (read-only)</td></tr>`).join('')}</tbody></table>
<details><summary>Add another fieldbus card</summary>${addCardControl(v, o)}</details></section>`;
}

const EVIDENCE: Record<string, string> = { code: 'code', constant: 'constant', comment: 'comment', cardConfig: 'card', assumption: 'assumed' };

function entryRow(p: FieldbusPortMap, e: FieldbusEntry): string {
	const r = e.registers;
	const regs = r.first === undefined ? '<span class="muted">unknown</span>' : `${r.first}${r.count > 1 ? `-${r.first + r.count - 1}` : ''}`;
	const loc = locLink(e.location);
	return `<tr><td>${esc(e.name)}</td><td>${e.slot}</td><td>${regs}</td><td>${r.count}</td><td>${esc(e.valueType)}</td><td>${esc(p.swap ?? '-')}</td><td>${loc}</td><td>${e.evidence.map(x => `<span class="badge ${x === 'assumption' ? 'assumed' : ''}">${esc(EVIDENCE[x] ?? x)}</span>`).join(' ')}</td><td><code>${esc(e.sourceExpr)}</code></td></tr>`;
}

function mapSection(v: FieldbusView): string {
	const ports = v.map.ports.map(p => `<h3>Port ${esc(p.port ?? '?')}: ${p.direction === 'toMaster' ? '1280 → master (read by the master)' : 'master → 1280'} <span class="muted">${esc(p.api)}, image size ${p.imageSize}</span></h3>
<table><thead><tr><th>Table</th><th>Slot</th><th>Register (Modicon)</th><th>Count</th><th>Type</th><th>Swap</th><th>Source</th><th>Evidence</th><th>Expression</th></tr></thead><tbody>${p.entries.map(e => entryRow(p, e)).join('')}</tbody></table>`).join('');
	// `map.messages` is the union of every port's messages plus project-wide ones; without it, fall back to the raw warnings.
	const messages: FieldbusMessage[] = v.map.messages ?? [...v.map.ports.flatMap(p => p.warnings), ...v.map.warnings].map(text => ({ severity: 'warning' as const, code: 'warning', text }));
	const inits = v.map.ports.filter(p => p.init).map(p => `Port ${esc(p.port ?? '?')}: init loop zero-fills slots ${p.init!.from}..${p.init!.to} (${locLink(p.init!.location)}); recognized, not a warning`);
	return `<section id="map"><h2>Image map</h2>${ports || '<p>No SetImage/GetImage calls found in the project.</p>'}${messagesHtml(messages, inits)}</section>`;
}

const SWAP_OPTS = ['None', 'Byte', 'Word', 'Both'];

function liveSection(v: FieldbusView): string {
	const swaps = `<option value="">card (${esc(v.configSwap ?? 'None')})</option>${SWAP_OPTS.map(s => `<option value="${s}">${s}</option>`).join('')}`;
	return `<section id="live"><h2>Live Modbus TCP (read only)</h2>
<p class="muted">Only reads (function 03 holding, 04 input). Nothing is ever sent to the device other than read requests.</p>
<p><label>Host <input type="text" id="lhost" value="${esc(v.defaultHost)}"></label> <label>Port <input type="number" id="lport" value="502"></label> <label>Unit <input type="number" id="lunit" value="1"></label> <label>Timeout ms <input type="number" id="ltimeout" value="2000"></label> <label>Swap override <select id="lswap">${swaps}</select></label></p>
<p><button data-act="readOnce">Read once</button> <label>Interval ms <input type="number" id="linterval" value="1000" min="${POLL_MIN_MS}"></label> <button data-act="poll">Poll</button> <button data-act="stop">Stop</button></p>
<h3>Manual range</h3>
<p><label>Function <select id="rfn"><option value="3">03 holding</option><option value="4">04 input</option></select></label> <label>Address <input type="number" id="raddr" value="400257"></label> <label><select id="rmode"><option value="modicon">Modicon</option><option value="zero">0-based</option></select></label> <label>Count <input type="number" id="rcount" value="10"></label> <label>Type <select id="rtype"><option>uint16</option><option>int16</option><option selected>int32</option><option>uint32</option><option>real32</option></select></label> <button data-act="readRange">Read range</button></p>
<div id="liveResult" role="status"><p class="muted">No data read yet.</p></div>
${probeControl(v)}</section>`;
}

/** "Probe size unit": read-only reads around the end of the image under each reading of FB.*.SIZE (FC03/FC04 only). */
function probeControl(v: FieldbusView): string {
	const supported = v.sizeInterpretations.filter(i => registersPerElement(i.type) !== undefined);
	const sides = (['output', 'input'] as const).map(side => {
		const it = supported.find(i => i.side === side);
		return `<option value="${side}"${it ? ` data-type="${esc(it.type)}" data-size="${it.size}"` : ''}>${side === 'output' ? 'Output (1280 → master)' : 'Input (master → 1280)'}</option>`;
	}).join('');
	const first = supported.find(i => i.side === 'output') ?? supported[0];
	const types = PROBE_TYPES.filter(t => registersPerElement(t) !== undefined).map(t => `<option${t === (first?.type ?? 'INT32') ? ' selected' : ''}>${t}</option>`).join('');
	return `<h3>Probe size unit</h3>
<p class="muted">Reads one register just inside and just past the end of the image under each reading of FB.*.SIZE (function 03/04 only) and reports whether the device answers or returns exception 02 (Illegal Data Address). Evidence: device. Nothing is saved and the card setting is unchanged. Uses the host, port, unit and timeout above; disabled while a poll runs.</p>
<p><label>Side <select id="pside">${sides}</select></label> <label>Function <select id="pfn"><option value="3">03 holding</option><option value="4">04 input</option></select></label> <label>Image base <input type="number" id="pbase" value="${v.probeBase ?? 400257}"></label> <label><select id="pmode"><option value="modicon">Modicon</option><option value="zero">0-based</option></select></label> <label>Type <select id="ptype">${types}</select></label> <label>Size <input type="number" id="psize" value="${first?.size ?? 1}" min="1" max="65535"></label> <button data-act="probeSize" id="probeBtn">Probe size unit</button></p>
<div id="probeResult" role="status"><p class="muted">No probe run yet.</p></div>`;
}

const STYLE = `body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:1em}section{border:1px solid var(--vscode-panel-border);padding:1em;margin:1em 0}table{border-collapse:collapse}th,td{border:1px solid var(--vscode-panel-border);padding:.2em .5em;text-align:left}input,select,button{color:var(--vscode-input-foreground);background:var(--vscode-input-background);margin:.2em}input[type=number]{width:7em}input[type=text]{min-width:14em}.greyed{opacity:.6}.muted{opacity:.7}.warn,.err{color:var(--vscode-editorWarning-foreground)}.err{color:var(--vscode-errorForeground)}.msgs{margin:.3em 0}.msgs h4{margin:.2em 0}.msgs.warn{color:var(--vscode-editorWarning-foreground)}.msgs.info{opacity:.85}.verdict.consistent{color:var(--vscode-testing-iconPassed)}.verdict.contradicted{color:var(--vscode-errorForeground)}caption{text-align:left;font-weight:bold}.badge{border:1px solid var(--vscode-panel-border);border-radius:3px;padding:0 .3em;font-size:.85em}.badge.assumed{color:var(--vscode-editorWarning-foreground)}a{color:var(--vscode-textLink-foreground)}`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const send = m => vscode.postMessage(m);
const live = () => ({host:$('lhost').value.trim(), port:Number($('lport').value), unitId:Number($('lunit').value), timeoutMs:Number($('ltimeout').value), swap:$('lswap').value || undefined});
const setPolling = on => { const b = $('probeBtn'); if (b) b.disabled = on; };
if ($('pside')) $('pside').addEventListener('change', e => { const o = e.target.selectedOptions[0]; if (o && o.dataset.type) { $('ptype').value = o.dataset.type; $('psize').value = o.dataset.size; } });
const fields = () => [...document.querySelectorAll('[data-key]')];
const setEditing = on => { fields().forEach(f => { f.disabled = !on; }); $('apply').disabled = !on; $('save').disabled = true; };
if ($('slotSelect')) $('slotSelect').addEventListener('change', e => send({type:'selectSlot', slot:Number(e.target.value)}));
if ($('editToggle')) $('editToggle').addEventListener('change', e => { setEditing(e.target.checked); send({type:'setEditing', editing:e.target.checked}); });
if ($('apply')) $('apply').addEventListener('click', () => {
  const edits = fields().filter(f => f.value !== f.dataset.orig).map(f => ({key:f.dataset.key, value:f.value}));
  $('save').disabled = true;
  if (!edits.length) { $('editMsg').textContent = 'No changes.'; return; }
  send({type:'apply', slot:Number($('slotSelect').value), edits});
});
if ($('save')) $('save').addEventListener('click', () => send({type:'save'}));
if ($('addCard')) $('addCard').addEventListener('click', () => { $('addMsg').textContent = 'Waiting for confirmation...'; send({type:'addCard', slot:Number($('addSlot').value)}); });
document.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  if (t instanceof HTMLAnchorElement && t.dataset.file) { e.preventDefault(); send({type:'open', file:t.dataset.file, line:Number(t.dataset.line)}); return; }
  const act = t.dataset.act;
  if (act === 'readOnce') send({type:'readOnce', ...live()});
  else if (act === 'poll') { setPolling(true); send({type:'poll', intervalMs:Number($('linterval').value), ...live()}); }
  else if (act === 'stop') { setPolling(false); send({type:'stop'}); }
  else if (act === 'probeSize') { $('probeResult').textContent = 'Probing...'; const l = live(); send({type:'probeSize', host:l.host, port:l.port, unitId:l.unitId, timeoutMs:l.timeoutMs, side:$('pside').value, fn:Number($('pfn').value), addressMode:$('pmode').value, base:Number($('pbase').value), valueType:$('ptype').value, size:Number($('psize').value)}); }
  else if (act === 'readRange') send({type:'readRange', ...live(), fn:Number($('rfn').value), addressMode:$('rmode').value, address:Number($('raddr').value), count:Number($('rcount').value), valueType:$('rtype').value});
});
window.addEventListener('message', e => {
  const m = e.data;
  if (!m || typeof m !== 'object') return;
  if (m.type === 'live') $('liveResult').innerHTML = m.html;
  else if (m.type === 'probeResult') $('probeResult').innerHTML = m.html;
  else if (m.type === 'pollState') setPolling(m.running);
  else if (m.type === 'addResult') { if ($('addMsg')) $('addMsg').innerHTML = m.html; }
  else if (m.type === 'editResult') { $('editMsg').innerHTML = m.html; $('save').disabled = !m.canSave; }
});
${REV_PICKER_SCRIPT}`;

export function renderFieldbusHtml(view: FieldbusView, o: FieldbusHtmlOptions): string {
	const n = esc(o.nonce);
	const csp = `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'`;
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${esc(o.title ?? 'iRite: Fieldbus Suite')}</title><style nonce="${n}">${STYLE}</style></head><body><h1>${esc(o.title ?? 'iRite: Fieldbus Suite')}</h1>${o.revPicker ?? ''}${cardSection(view, o)}${mapSection(view)}${liveSection(view)}<script nonce="${n}">${SCRIPT}</script></body></html>`;
}
