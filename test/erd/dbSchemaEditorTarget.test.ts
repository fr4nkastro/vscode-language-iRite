import { afterEach, expect, it, vi } from 'vitest';
import * as path from 'node:path';

const P = (n: string): string => path.join('/project', n);
const mocks = vi.hoisted(() => ({ commands: new Map<string, Function>(), panels: [] as any[], names: ['main.rev'], reads: [] as string[], pick: undefined as string | undefined, errors: [] as string[] }));
vi.mock('vscode', () => ({
 ViewColumn: { Active: 1 },
 commands: { registerCommand: (id: string, fn: Function) => { mocks.commands.set(id, fn); return { dispose() {} }; } },
 window: {
  createWebviewPanel: () => { const panel: any = { webview: { html: '', onDidReceiveMessage() {} } }; mocks.panels.push(panel); return panel; },
  showWarningMessage: vi.fn(), showInformationMessage: vi.fn(), showErrorMessage: (m: string) => { mocks.errors.push(m); },
 },
}));
vi.mock('fs', () => ({ readFileSync: (f: string) => { mocks.reads.push(f); return Buffer.from('<Indicator><ConfigHash value="x"/><Config>\nDB.SCHEMA#1=10,0,A,3,4\nDB.ALIAS#1=T\n</Config></Indicator>'); } }));
vi.mock('../../src/commands/locateProject', () => ({ locateMainSrc: async () => '/project/main.src' }));
vi.mock('../../src/commands/revSelection', async () => {
 const { makeRevSelection } = await import('./revSelectionFake');
 return { revSelection: makeRevSelection(() => mocks.names, () => mocks.pick) };
});

afterEach(() => { vi.resetModules(); mocks.commands.clear(); mocks.panels.length = 0; mocks.reads.length = 0; mocks.errors.length = 0; mocks.names = ['main.rev']; mocks.pick = undefined; });

async function run(arg?: unknown) {
 const { registerDbSchemaEditor } = await import('../../src/commands/dbSchemaEditor');
 registerDbSchemaEditor({ subscriptions: [] } as any);
 await mocks.commands.get('irite.editDatabaseSchema')!(arg);
}

it.each([['main.rev'], ['only.rev']])('single .rev (%s) is the file read, without a prompt', async name => {
 mocks.names = [name];
 await run();
 expect(mocks.reads).toEqual([P(name)]);
 expect(mocks.panels).toHaveLength(1);
});

it('does not hard-code main.rev: the shared selection decides among several', async () => {
 mocks.names = ['main.rev', 'b.rev', 'c.rev'];
 await run(); // main.rev wins as before
 expect(mocks.reads).toEqual([P('main.rev')]);
 mocks.names = ['a.rev', 'b.rev'];
 mocks.pick = P('b.rev');
 mocks.reads.length = 0;
 await run();
 expect(mocks.reads).toEqual([P('b.rev')]);
 mocks.reads.length = 0;
 await run({ fsPath: P('a.rev') }); // explicit .rev argument
 expect(mocks.reads).toEqual([P('a.rev')]);
});

it('reports a project without .rev files', async () => {
 mocks.names = [];
 await run();
 expect(mocks.panels).toHaveLength(0);
 expect(mocks.errors[0]).toContain('No .rev');
});
