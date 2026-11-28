/**
 * Default `.rev` of the LM tools (issue #28 / #27, pure: no `vscode` import). Without `rev` a tool uses the shared
 * active `.rev` of the project, resolved by an injected provider (`ToolContext.activeRev`, backed by the vscode
 * `revSelection.peek`, never prompting). Every tool result that used a `.rev` names it (`revUsed`).
 */
import * as path from "node:path";
import { confine, isInside, resolveTarget } from "./paths";
import type { PathDeps } from "./paths";

export type ActiveRevProvider = (projectDir: string) => { path?: string; reason: string };

/** What a result states about the `.rev` it used (S6). */
export interface RevUsed {
	file: string;
	reason: string;
	slot?: number;
	slots?: number[];
}

export type RevTarget = { ok: true; path: string; reason: string; file: string } | { ok: false; error: string };

interface Deps extends PathDeps {
	activeRev?: ActiveRevProvider;
}

/** Workspace-relative path (forward slashes) of a file inside an open workspace folder. */
export function workspaceRelative(file: string, deps: PathDeps): string {
	const root = deps.roots.find((r) => isInside(r, file));
	return (root ? path.relative(path.resolve(root), path.resolve(file)) : file).split(path.sep).join("/");
}

const askMessage = (dir: string, reason: string): string =>
	reason === "none"
		? `No .rev file found in ${dir}; pass "rev" with the path of a .rev or run "iRite: Select active .rev"`
		: `Several .rev files in ${dir} and none is selected as active; pass "rev" or run "iRite: Select active .rev"`;

/** The project folder the active `.rev` belongs to (the single workspace project, as before). */
async function activeProject(deps: Deps): Promise<{ ok: true; dir: string } | { ok: false; error: string }> {
	const p = await resolveTarget(undefined, "project", deps);
	if (!p.ok) return p;
	const lower = p.path.toLowerCase();
	return { ok: true, dir: lower.endsWith(".rev") || lower.endsWith(".src") ? path.dirname(p.path) : p.path };
}

/** Looks up the active `.rev` of the project without failing on ask/none (the caller decides). */
export async function peekActive(projectDirPath: string, deps: Deps): Promise<{ path?: string; file?: string; reason: string; error?: string }> {
	const a = deps.activeRev?.(projectDirPath);
	if (!a) return { reason: "none" };
	if (!a.path) return { reason: a.reason, error: askMessage(projectDirPath, a.reason) };
	const c = confine(a.path, deps);
	if (!c.ok) return { reason: a.reason, error: c.error };
	if (!deps.exists(c.path)) return { reason: a.reason, error: `File not found: ${a.path}` };
	return { path: c.path, file: workspaceRelative(c.path, deps), reason: a.reason };
}

/** Explicit `rev` (confined) or, when omitted, the active `.rev` (or, without a provider, the project's `main.rev`). */
export async function resolveRev(rev: string | undefined, deps: Deps): Promise<RevTarget> {
	if (rev !== undefined) {
		const r = await resolveTarget(rev, "rev", deps);
		return r.ok ? { ok: true, path: r.path, reason: "explicit", file: workspaceRelative(r.path, deps) } : r;
	}
	if (!deps.activeRev) {
		const r = await resolveTarget(undefined, "rev", deps);
		return r.ok ? { ok: true, path: r.path, reason: "main", file: workspaceRelative(r.path, deps) } : r;
	}
	const proj = await activeProject(deps);
	if (!proj.ok) return proj;
	const a = await peekActive(proj.dir, deps);
	return a.path ? { ok: true, path: a.path, reason: a.reason, file: a.file as string } : { ok: false, error: a.error ?? askMessage(proj.dir, a.reason) };
}

export const revUsed = (t: { file: string; reason: string }, extra: { slot?: number; slots?: number[] } = {}): RevUsed => ({ file: t.file, reason: t.reason, ...extra });
