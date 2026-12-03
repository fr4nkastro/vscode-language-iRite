import { afterEach, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import { revFixture, v310Lines } from '../rev/fieldbusFixtures';

const P = (n: string): string => path.join('/project', n);
const mocks = vi.hoisted(() => ({ commands: new Map<string, Function>(), panels: [] as any[], names: ['main.rev'], reads: [] as string[], pick: undefined as string | undefined, files: {} as Record<string, Buffer> }));
vi.mock('vscode', () => ({
	RelativePattern: class { constructor(..._a: unknown[]) {} },
	ViewColumn: { Beside: 2, One: 1 },
	commands: { registerCommand: (id: string, fn: Function) => { mocks.commands.set(id, fn); return { dispose() {} }; } },
	workspace: { createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }) },
	window: {
		createWebviewPanel: () => {
			const panel: any = { webview: { html: '', cspSource: 'v:', onDidReceiveMessage(fn: Function) { panel.receive = fn; }, postMessage: vi.fn() }, onDidDispose() {}, reveal: vi.fn() };
			mocks.panels.push(panel);
			return panel;
		},
		showWarningMessage: vi.fn(), showInformationMessage: vi.fn(), showErrorMessage: vi.fn(),
	},
}));
vi.mock('fs', () => ({ readFileSync: (f: string) => { mocks.reads.push(f); return mocks.files[f] ?? Buffer.from(''); }, existsSync: () => false }));
vi.mock('../../src/commands/locateProject', () => ({ locateMainSrc: async () => '/project/main.src', readText: () => '' }));
vi.mock('../../src/irite', () => ({ loadIriteProject: () => ({ files: [], databases: [], routines: [], diagnostics: [], calls: [], constants: [], types: [] }) }));
vi.mock('../../src/commands/revSelection', async () => {
	const { makeRevSelection } = await import('../erd/revSelectionFake');
	return { revSelection: makeRevSelection(() => mocks.names, () => mocks.pick) };
});

const rev = (slots: number[]) => Buffer.from(revFixture({ assembly: 'rev1280.v310.dll', fb: slots.flatMap(s => v310Lines(s)) }), 'latin1');
afterEach(async () => {
	(await import('../../src/commands/revSelection') as any).revSelection.clear();
	vi.resetModules(); mocks.commands.clear(); mocks.panels.length = 0; mocks.reads.length = 0; mocks.names = ['main.rev']; mocks.pick = undefined; mocks.files = {}; vi.clearAllMocks();
});

async function open() {
	const { registerFieldbusCommand } = await import('../../src/commands/fieldbus');
	registerFieldbusCommand({ subscriptions: [] } as any);
	await mocks.commands.get('irite.fieldbus')!();
	return mocks.panels[0];
}

it.each([['main.rev'], ['only.rev']])('single .rev (%s): same file chosen, no prompt, dropdown shows it', async name => {
	mocks.names = [name];
	mocks.files[P(name)] = rev([1]);
	const panel = await open();
	expect(mocks.reads[0]).toBe(P(name));
	expect(panel.webview.html).toContain(`${name} — fieldbus: slot 1</option>`);
	expect(panel.webview.html).toContain(`selected>${name} — fieldbus: slot 1`);
});

it('main.rev among several wins without a prompt (as before)', async () => {
	mocks.names = ['a.rev', 'main.rev'];
	mocks.files[P('main.rev')] = rev([1]); mocks.files[P('a.rev')] = rev([]);
	await open();
	expect(mocks.reads[0]).toBe(P('main.rev'));
});

it('no .rev keeps the existing no-card view', async () => {
	mocks.names = [];
	const panel = await open();
	expect(panel.webview.html).toContain('No .rev files in the project folder');
	expect(panel.webview.html).toContain('there is no readable .rev');
});

it('selectRev re-renders from the chosen file in one step (card, labels); invalid paths are ignored', async () => {
	mocks.names = ['main.rev', 'b.rev'];
	mocks.files[P('main.rev')] = rev([1]); mocks.files[P('b.rev')] = rev([]);
	const panel = await open();
	expect(panel.webview.html).not.toContain('This .rev has no FB lines');
	await panel.receive({ type: 'selectRev', path: P('nope.rev') });
	expect(panel.webview.html).not.toContain('This .rev has no FB lines');
	await panel.receive({ type: 'selectRev', path: P('b.rev') });
	expect(panel.webview.html).toContain('This .rev has no FB lines');
	expect(panel.webview.html).toContain('selected>b.rev — no fieldbus card');
	expect(mocks.reads.at(-1)).toBe(P('b.rev'));
});
