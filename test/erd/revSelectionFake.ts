// In-memory stand-in for the vscode-bound `revSelection` service (src/commands/revSelection.ts), built on the real pure rules.
import * as path from 'node:path';
import { listRevFiles, resolveActiveRev } from '../../src/revselect/revSelection';

export function makeRevSelection(readdir: (dir: string) => string[], pick?: () => string | undefined) {
	let saved: string | undefined;
	const listeners: ((e: { projectDir: string; revPath: string }) => void)[] = [];
	const service = {
		list: (dir: string) => listRevFiles(dir, readdir),
		peek: (dir: string, explicit?: string) => resolveActiveRev({ explicit, saved, entries: listRevFiles(dir, readdir) }),
		async resolve(dir: string, o: { explicit?: string; interactive: boolean }) {
			const r = service.peek(dir, o.explicit);
			if (r.reason !== 'ask' || !o.interactive) return r;
			const p = pick?.();
			if (!p) return r;
			await service.set(dir, p);
			return { path: p, reason: 'saved' as const };
		},
		async set(dir: string, revPath: string) {
			const hit = listRevFiles(dir, readdir).find(e => e.path.toLowerCase() === path.resolve(revPath).toLowerCase() || e.path.toLowerCase() === revPath.toLowerCase());
			if (!hit) return false;
			saved = hit.path;
			listeners.slice().forEach(l => l({ projectDir: dir, revPath: hit.path }));
			return true;
		},
		onDidChange(l: (e: { projectDir: string; revPath: string }) => void) {
			listeners.push(l);
			return { dispose() { listeners.splice(listeners.indexOf(l), 1); } };
		},
		/** Forget the saved selection and every listener (tests share the module instance). */
		clear() { saved = undefined; listeners.length = 0; },
		get listenerCount() { return listeners.length; },
	};
	return service;
}
