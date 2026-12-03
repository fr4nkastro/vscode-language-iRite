// Pure shared `.rev` selection logic (issue #27). No `vscode` imports.
import * as path from "path";

export interface RevEntry {
	name: string;
	path: string;
}

export type RevReason = "explicit" | "saved" | "main" | "only" | "ask" | "none";

export interface RevResolution {
	path?: string;
	reason: RevReason;
}

const isMain = (name: string): boolean => name.toLowerCase() === "main.rev";

/** `*.rev` files directly in `dir` (case-insensitive), `main.rev` first, then alphabetical. */
export function listRevFiles(dir: string, readdir: (dir: string) => string[]): RevEntry[] {
	let names: string[];
	try {
		names = readdir(dir);
	} catch {
		return [];
	}
	return names
		.filter((n) => n.toLowerCase().endsWith(".rev"))
		.sort((a, b) => {
			if (isMain(a) !== isMain(b)) {
				return isMain(a) ? -1 : 1;
			}
			const la = a.toLowerCase();
			const lb = b.toLowerCase();
			return la < lb ? -1 : la > lb ? 1 : a < b ? -1 : a > b ? 1 : 0;
		})
		.map((name) => ({ name, path: path.join(dir, name) }));
}

/** Order: explicit, saved (if still listed), `main.rev`, the only `.rev`, ask, none. */
export function resolveActiveRev(input: { explicit?: string; saved?: string; entries: RevEntry[] }): RevResolution {
	const { explicit, saved, entries } = input;
	if (explicit) {
		return { path: explicit, reason: "explicit" };
	}
	if (saved) {
		const key = saved.toLowerCase();
		const hit = entries.find((e) => e.path.toLowerCase() === key);
		if (hit) {
			return { path: hit.path, reason: "saved" };
		}
	}
	const main = entries.find((e) => isMain(e.name));
	if (main) {
		return { path: main.path, reason: "main" };
	}
	if (entries.length === 1) {
		return { path: entries[0].path, reason: "only" };
	}
	return { reason: entries.length === 0 ? "none" : "ask" };
}

function esc(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** `<select id="revSelect">` markup; the webview's own script posts `{type:'selectRev', path}` on change. */
export function renderRevSelect(entries: RevEntry[], selectedPath?: string, labels?: Record<string, string>): string {
	if (entries.length === 0) {
		return '<span id="revSelectEmpty">No .rev files in the project folder</span>';
	}
	const sel = selectedPath?.toLowerCase();
	const options = entries.map((e) => {
		const label = labels?.[e.path];
		const text = label ? `${e.name} — ${label}` : e.name;
		const selected = sel !== undefined && e.path.toLowerCase() === sel ? " selected" : "";
		return `<option value="${esc(e.path)}"${selected}>${esc(text)}</option>`;
	});
	return `<select id="revSelect" title="Active .rev">${options.join("")}</select>`;
}

/** Snippet for a webview script that already has `vscode = acquireVsCodeApi()` in scope. */
export const REV_SELECT_SCRIPT =
	"(function(){var s=document.getElementById('revSelect');if(s){s.addEventListener('change',function(){vscode.postMessage({type:'selectRev',path:s.value});});}})();";

export function parseSelectRevMessage(msg: unknown): { type: "selectRev"; path: string } | undefined {
	if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
		return undefined;
	}
	const keys = Object.keys(msg);
	if (keys.length !== 2 || !keys.includes("type") || !keys.includes("path")) {
		return undefined;
	}
	const m = msg as { type: unknown; path: unknown };
	if (m.type !== "selectRev" || typeof m.path !== "string") {
		return undefined;
	}
	if (m.path.length === 0 || m.path.length > 1024 || !m.path.toLowerCase().endsWith(".rev")) {
		return undefined;
	}
	return { type: "selectRev", path: m.path };
}
