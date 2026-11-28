// "iRite: Fieldbus Suite" (`irite.fieldbus`): card editor (opt-in write), inferred image map, live READ-ONLY Modbus TCP.
// vscode-bound; pure logic lives in src/fieldbusview, src/fieldbus, src/rev/fieldbus*, src/modbus. Feature: odd/tasks/fieldbus-suite.md.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { backupPath } from '../editor/backup';
import { projectSource } from '../erd/erdEditSession';
import { loadIriteProject } from '../irite';
import type { IriteProjectModel } from '../irite';
import { readRegisters } from '../modbus/client';
import { ProbeError, planProbe, runProbe } from '../modbus/probe';
import { parseRev } from '../rev';
import { readConfigHash } from '../rev/configHash';
import { checkFieldbusEdits, readFieldbusCards } from '../rev/fieldbus';
import type { FieldbusEdit } from '../rev/fieldbus';
import { saveFieldbusAddCard } from '../rev/fieldbusAdd';
import { atomicFieldbusWrite, saveFieldbus } from '../rev/fieldbusSave';
import { renderFieldbusHtml } from '../fieldbusview/html';
import { decodeLiveEntries, esc, liveRange, renderLive, resolveManualRange } from '../fieldbusview/live';
import type { LiveState } from '../fieldbusview/live';
import { parseFieldbusMessage } from '../fieldbusview/messages';
import { renderProbe } from '../fieldbusview/probeView';
import type { ProbeState } from '../fieldbusview/probeView';
import type { FieldbusMessage, LiveParams } from '../fieldbusview/messages';
import { buildFieldbusView } from '../fieldbusview/model';
import { buildFieldbusLabels, renderRevPicker, renderRevPickerInner , explicitRevArg } from '../fieldbusview/revPicker';
import type { FieldbusView } from '../fieldbusview/model';
import { locateMainSrc, readText } from './locateProject';
import { revSelection } from './revSelection';

const VIEW_TYPE = 'irite.fieldbus';
const SAVE_LABEL = 'Save and keep a backup';
const ADD_LABEL = 'Add card and keep a backup';

class FieldbusPanel {
	private static panels = new Map<string, FieldbusPanel>();
	private readonly watchers: vscode.Disposable[] = [];
	private refreshTimer: NodeJS.Timeout | undefined;
	private pollTimer: NodeJS.Timeout | undefined;
	private pollGeneration = 0;
	private polling = false;
	private probing = false;
	private project: IriteProjectModel | undefined;
	private view: FieldbusView | undefined;
	private target: string | undefined;
	private revPath: string | undefined;
	private bytes: Buffer | undefined;
	private slot: number | undefined;
	private editing = false;
	private staged: FieldbusEdit[] | undefined;
	private busy = false;
	private disposed = false;

	private constructor(private readonly panel: vscode.WebviewPanel, private readonly mainSrc: string, initialRev: string | undefined) {
		this.revPath = initialRev;
		const dir = path.dirname(mainSrc);
		const schedule = (): void => {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = setTimeout(() => { if (!this.editing && !this.staged && !this.busy) this.render(); }, 300);
		};
		for (const glob of ['*.rev', '**/*.iri', '**/*.src']) {
			const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dir, glob));
			w.onDidChange(schedule);
			w.onDidCreate(() => { if (glob === '*.rev') this.refreshList(); schedule(); });
			w.onDidDelete(() => { if (glob === '*.rev') this.refreshList(); schedule(); });
			this.watchers.push(w);
		}
		this.watchers.push(revSelection.onDidChange(e => {
			if (path.resolve(e.projectDir).toLowerCase() === path.resolve(dir).toLowerCase()) void this.follow(e.revPath);
		}));
		panel.webview.onDidReceiveMessage((m: unknown) => { void this.onMessage(m); });
		panel.onDidDispose(() => {
			this.disposed = true;
			this.stopPoll();
			clearTimeout(this.refreshTimer);
			this.watchers.forEach(w => w.dispose());
			FieldbusPanel.panels.delete(mainSrc.toLowerCase());
		});
		this.render();
	}

	static async open(mainSrc: string, explicit?: string): Promise<void> {
		const key = mainSrc.toLowerCase();
		const existing = FieldbusPanel.panels.get(key);
		if (existing) {
			existing.panel.reveal();
			if (explicit) await revSelection.set(path.dirname(mainSrc), explicit);
			return;
		}
		const resolved = await revSelection.resolve(path.dirname(mainSrc), { explicit, interactive: true });
		if (FieldbusPanel.panels.has(key)) { FieldbusPanel.panels.get(key)!.panel.reveal(); return; }
		const panel = vscode.window.createWebviewPanel(VIEW_TYPE, `Fieldbus: ${path.basename(path.dirname(mainSrc))}`, vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
		FieldbusPanel.panels.set(key, new FieldbusPanel(panel, mainSrc, resolved.path));
	}

	/** Keeps the panel's file while it is still listed; otherwise takes the shared selection. */
	private pickTarget(): void {
		const dir = path.dirname(this.mainSrc);
		const listed = revSelection.list(dir).some(e => e.path.toLowerCase() === this.revPath?.toLowerCase());
		if (!listed) this.revPath = revSelection.peek(dir).path;
		this.target = this.revPath;
	}

	private pickerHtml(inner = false): string {
		const entries = revSelection.list(path.dirname(this.mainSrc));
		return (inner ? renderRevPickerInner : renderRevPicker)(entries, this.revPath, buildFieldbusLabels(entries, f => fs.readFileSync(f)));
	}

	/** The `.rev` list changed (file added/removed): refresh the dropdown without touching edit state. */
	private refreshList(): void {
		if (!this.disposed) this.post({ type: 'revList', html: this.pickerHtml(true) });
	}

	/** The shared selection changed (here or elsewhere): confirm discarding staged edits, then re-render from that file. */
	private async follow(revPath: string): Promise<void> {
		if (this.disposed || this.busy || revPath.toLowerCase() === this.revPath?.toLowerCase()) return;
		if (this.staged && !(await this.confirmDiscard(revPath))) { this.post({ type: 'revSelectReset', path: this.revPath }); return; }
		this.revPath = revPath;
		this.slot = undefined;
		this.render();
	}

	private async confirmDiscard(next: string): Promise<boolean> {
		const label = 'Discard and switch';
		return (await vscode.window.showWarningMessage(`Switch to ${path.basename(next)}? The staged fieldbus edits for ${path.basename(this.target ?? '')} are not saved and will be discarded.`, { modal: true }, label)) === label;
	}

	private async selectRev(revPath: string): Promise<void> {
		if (this.busy) { this.post({ type: 'revSelectReset', path: this.revPath }); return; }
		if (this.staged) {
			if (!(await this.confirmDiscard(revPath))) { this.post({ type: 'revSelectReset', path: this.revPath }); return; }
			this.staged = undefined;
		}
		if (!(await revSelection.set(path.dirname(this.mainSrc), revPath))) this.post({ type: 'revSelectReset', path: this.revPath });
	}

	private render(): void {
		this.editing = false;
		this.staged = undefined;
		try {
			this.project = loadIriteProject(this.mainSrc, readText);
			this.pickTarget();
			let rev;
			this.bytes = undefined;
			try { this.bytes = this.target ? fs.readFileSync(this.target) : undefined; } catch { /* map stays available */ }
			if (this.bytes) rev = parseRev(this.bytes.toString('utf8'));
			this.view = buildFieldbusView(this.project, rev, this.slot);
			this.slot = this.view.selected?.slot;
			this.panel.webview.html = renderFieldbusHtml(this.view, {
				cspSource: this.panel.webview.cspSource,
				nonce: crypto.randomBytes(16).toString('base64'),
				title: `Fieldbus Suite: ${path.basename(path.dirname(this.mainSrc))}`,
				addCardBlocked: this.addCardBlocked(),
				revPicker: this.pickerHtml(),
			});
		} catch (e) {
			this.panel.webview.html = '<!DOCTYPE html><html><body>Could not render the Fieldbus Suite.</body></html>';
			console.error('iRite Fieldbus failed', e);
		}
	}

	private post(m: object): void {
		if (!this.disposed) void this.panel.webview.postMessage(m);
	}

	private async onMessage(raw: unknown): Promise<void> {
		const msg = parseFieldbusMessage(raw);
		if (!msg) return;
		switch (msg.type) {
			case 'open': return this.open(msg);
			case 'selectRev': return this.selectRev(msg.path);
			case 'selectSlot': this.slot = msg.slot; this.render(); return;
			case 'setEditing': this.editing = msg.editing && !!this.view?.selected; if (!msg.editing) this.staged = undefined; return;
			case 'apply': return this.apply(msg);
			case 'save': return this.save();
			case 'addCard': return this.addCard(msg.slot);
			case 'stop': this.stopPoll(); return;
			case 'readOnce': this.stopPoll(); await this.readEntries(msg); return;
			case 'poll': this.startPoll(msg); return;
			case 'readRange': this.stopPoll(); await this.readRange(msg); return;
			case 'probeSize': return this.probeSize(msg);
		}
	}

	private async open(msg: Extract<FieldbusMessage, { type: 'open' }>): Promise<void> {
		const file = projectSource(this.project?.files ?? [], msg.file);
		if (!file) return;
		const line = Math.max(0, msg.line - 1);
		await vscode.window.showTextDocument(vscode.Uri.file(file), { selection: new vscode.Range(line, 0, line, 0), viewColumn: vscode.ViewColumn.One });
	}

	// ---- card edit (S1) --------------------------------------------------------------------------------------

	private editReply(html: string, canSave: boolean): void {
		this.post({ type: 'editResult', html, canSave });
	}

	private apply(msg: Extract<FieldbusMessage, { type: 'apply' }>): void {
		this.staged = undefined;
		if (!this.editing || !this.bytes) return this.editReply('<p class="err">Turn Edit on first.</p>', false);
		if (!this.target) return this.editReply('<p class="err">No .rev to write; editing is disabled.</p>', false);
		const card = readFieldbusCards(parseRev(this.bytes.toString('utf8'))).find(c => c.slot === msg.slot);
		if (!card) return this.editReply('<p class="err">That slot has no fieldbus card configuration; adding cards is not supported.</p>', false);
		const edits: FieldbusEdit[] = msg.edits.map(e => ({ slot: msg.slot, key: e.key, value: e.value }));
		const r = checkFieldbusEdits(card, edits);
		const list = (cls: string, items: string[]) => (items.length ? `<ul class="${cls}">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : '');
		const changed = r.edits.filter(e => !e.unchanged);
		let html = list('err', r.errors) + list('warn', r.warnings);
		if (r.errors.length) return this.editReply(html + '<p class="err">Fix the errors; nothing can be saved.</p>', false);
		if (!changed.length) return this.editReply(html + '<p>No changes to save.</p>', false);
		html += `<p>Will change: ${changed.map(e => `<code>${esc(e.key)}</code> → <code>${esc(e.value)}</code>${e.derived ? ' (derived)' : ''}`).join(', ')}. Press Save to write.</p>`;
		this.staged = changed.map(e => ({ slot: e.slot, key: e.key, value: e.value }));
		this.editReply(html, true);
	}

	private async save(): Promise<void> {
		const target = this.target;
		const original = this.bytes;
		const edits = this.staged;
		if (this.busy || !target || !original || !edits) return this.editReply('<p class="err">Nothing to save.</p>', false);
		this.busy = true;
		let backup = '';
		try {
			const cards = await saveFieldbus(original, edits, {
				read: () => fs.readFileSync(target),
				confirm: async () => (await vscode.window.showWarningMessage(`Save fieldbus card configuration to ${path.basename(target)}?`, {
					modal: true,
					detail: 'A backup is made first and ConfigHash is recomputed. Only the values of the existing FB.* lines change. This is unverified in Revolution and on a 1280: open the file in Revolution and test on an indicator.',
				}, SAVE_LABEL)) === SAVE_LABEL,
				backup: () => { backup = backupPath(target, fs.existsSync, new Date()); fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL); },
				noChanges: () => { void vscode.window.showInformationMessage('iRite: No fieldbus changes to save.'); },
				write: next => {
					const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(16).toString('hex')}.tmp`);
					atomicFieldbusWrite(target, temporary, next, {
						writeTemp: (file, data) => fs.writeFileSync(file, data, { flag: 'wx', mode: fs.statSync(target).mode }),
						rename: (from, to) => fs.renameSync(from, to),
					});
				},
			}, { expectedConfigHash: readConfigHash(original.toString('latin1')) });
			this.busy = false;
			if (!cards) { this.editReply('<p>Nothing was written.</p>', false); this.staged = undefined; return; }
			void vscode.window.showInformationMessage(`iRite: fieldbus configuration saved. Backup: ${path.basename(backup)}. Unverified in Revolution/1280: check it there.`);
			this.render();
		} catch (e) {
			this.busy = false;
			this.staged = undefined;
			const message = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(`iRite: ${message}`);
			this.editReply(`<p class="err">${esc(message)}</p>`, false);
		}
	}

	// ---- add a card (S7) --------------------------------------------------------------------------------------

	/** Why a card cannot be added now (no readable .rev), else undefined. */
	private addCardBlocked(): string | undefined {
		if (!this.bytes) return 'there is no readable .rev next to main.src';
		return undefined;
	}

	private addReply(html: string): void {
		this.post({ type: 'addResult', html });
	}

	private async addCard(slot: number): Promise<void> {
		const target = this.target;
		const original = this.bytes;
		const blocked = this.addCardBlocked();
		if (this.busy || !target || !original || blocked) return this.addReply(`<p class="err">${esc(blocked ?? 'Busy or nothing to save; try again.')}.</p>`);
		if (this.staged) return this.addReply('<p class="err">Save or discard the staged card edits first.</p>');
		this.busy = true;
		let backup = '';
		try {
			const cards = await saveFieldbusAddCard(original, slot, {
				read: () => fs.readFileSync(target),
				confirm: async () => (await vscode.window.showWarningMessage(`Add a fieldbus card in slot ${slot} of ${path.basename(target)}?`, {
					modal: true,
					detail: `The HARDWARE value of slot ${slot} is set from 0 to Fieldbus (8) and the whole default FB.* block of this file is written, in Revolution's order. A backup is made first and ConfigHash is recomputed; no other line changes. This is unverified in Revolution and on a 1280: open the file in Revolution and test on an indicator.`,
				}, ADD_LABEL)) === ADD_LABEL,
				backup: () => { backup = backupPath(target, fs.existsSync, new Date()); fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL); },
				write: next => {
					const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(16).toString('hex')}.tmp`);
					atomicFieldbusWrite(target, temporary, next, {
						writeTemp: (file, data) => fs.writeFileSync(file, data, { flag: 'wx', mode: fs.statSync(target).mode }),
						rename: (from, to) => fs.renameSync(from, to),
					});
				},
			}, { expectedConfigHash: readConfigHash(original.toString('latin1')) });
			this.busy = false;
			if (!cards) return this.addReply('<p>Nothing was written.</p>');
			void vscode.window.showInformationMessage(`iRite: fieldbus card added in slot ${slot}. Backup: ${path.basename(backup)}. Unverified in Revolution/1280: check it there.`);
			this.slot = slot;
			this.render();
		} catch (e) {
			this.busy = false;
			const message = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(`iRite: ${message}`);
			this.addReply(`<p class="err">${esc(message)}</p>`);
		}
	}

	// ---- live Modbus (S4, read only) -------------------------------------------------------------------------

	private postLive(state: LiveState): void {
		this.post({ type: 'live', html: renderLive(state) });
	}

	private async fetch(p: LiveParams, fn: 3 | 4, address: number, count: number): Promise<number[] | undefined> {
		const r = await readRegisters({ host: p.host, port: p.port, unitId: p.unitId, fn, address, quantity: count, timeoutMs: p.timeoutMs });
		if (r.ok) return r.registers;
		const code = r.error.kind === 'connection' && r.error.code ? ` (${r.error.code})` : '';
		this.postLive({ kind: 'error', message: `${r.error.kind}: ${r.error.message}${code}` });
		return undefined;
	}

	private async readEntries(p: LiveParams): Promise<boolean> {
		const range = this.view ? liveRange(this.view.map) : undefined;
		if (!this.view || !range) { this.postLive({ kind: 'error', message: 'No toMaster entry with a known register: nothing to read. Use the manual range.' }); return false; }
		const regs = await this.fetch(p, range.fn, range.address, range.count);
		if (!regs) return false;
		this.postLive({ kind: 'entries', startAddress: range.address, registers: regs, rows: decodeLiveEntries(this.view.map, range, regs, p.swap), at: new Date().toLocaleTimeString() });
		return true;
	}

	private async readRange(m: Extract<FieldbusMessage, { type: 'readRange' }>): Promise<void> {
		const r = resolveManualRange(m);
		if ('error' in r) { this.postLive({ kind: 'error', message: r.error }); return; }
		const regs = await this.fetch(m, r.fn, r.address, r.count);
		if (regs) this.postLive({ kind: 'range', startAddress: r.address, registers: regs, valueType: m.valueType, swap: m.swap ?? this.view?.configSwap ?? 'None', at: new Date().toLocaleTimeString() });
	}

	/** Read-only size-unit probe (S5, issue #28): FC03/FC04 reads only; the result is shown, never saved. Refused while a poll runs. */
	private async probeSize(m: Extract<FieldbusMessage, { type: 'probeSize' }>): Promise<void> {
		const reply = (s: ProbeState): void => this.post({ type: 'probeResult', html: renderProbe(s) });
		if (this.polling) return reply({ kind: 'error', message: 'A poll is running: stop it before probing the size unit.' });
		if (this.probing) return reply({ kind: 'error', message: 'A probe is already running.' });
		const base = resolveManualRange({ fn: m.fn, addressMode: m.addressMode, address: m.base, count: 1 });
		if ('error' in base) return reply({ kind: 'error', message: base.error });
		this.probing = true;
		try {
			const plan = planProbe({ base: base.address, fn: m.fn, type: m.valueType, size: m.size });
			const result = await runProbe(plan, readRegisters, { host: m.host, port: m.port, unitId: m.unitId, timeoutMs: m.timeoutMs });
			reply({ kind: 'result', side: m.side, result });
		} catch (e) {
			reply({ kind: 'error', message: e instanceof ProbeError || e instanceof Error ? e.message : String(e) });
		} finally {
			this.probing = false;
		}
	}

	private startPoll(m: Extract<FieldbusMessage, { type: 'poll' }>): void {
		this.stopPoll();
		this.polling = true;
		this.post({ type: 'pollState', running: true });
		const generation = this.pollGeneration;
		const tick = async (): Promise<void> => {
			const ok = await this.readEntries(m);
			if (this.disposed || generation !== this.pollGeneration) return;
			if (!ok) { this.pollGeneration++; this.polling = false; this.post({ type: 'pollState', running: false }); return; } // an error stops the poll; the error stays visible
			this.pollTimer = setTimeout(() => { void tick(); }, m.intervalMs);
		};
		void tick();
	}

	private stopPoll(): void {
		this.pollGeneration++;
		clearTimeout(this.pollTimer);
		this.pollTimer = undefined;
		if (this.polling) { this.polling = false; this.post({ type: 'pollState', running: false }); }
	}
}

export function registerFieldbusCommand(context: vscode.ExtensionContext): void {
	context.subscriptions.push(vscode.commands.registerCommand('irite.fieldbus', async (arg?: unknown) => {
		const main = await locateMainSrc(arg);
		if (!main) { void vscode.window.showErrorMessage('iRite: no main.src found. Open a project containing main.src.'); return; }
		const explicit = explicitRevArg(arg);
		await FieldbusPanel.open(main, explicit);
	}));
}
