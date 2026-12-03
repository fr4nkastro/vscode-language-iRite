// Shared active `.rev` service (issue #27, vscode-bound). Pure rules live in src/revselect/revSelection.ts.
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { listRevFiles, resolveActiveRev, type RevEntry, type RevResolution } from "../revselect/revSelection";
import { locateMainSrc } from "./locateProject";

export interface RevChangeEvent {
	projectDir: string;
	revPath: string;
}

const STATE_PREFIX = "irite.activeRev:";
const key = (projectDir: string): string => STATE_PREFIX + path.resolve(projectDir).toLowerCase();

class RevSelectionService {
	private context?: vscode.ExtensionContext;
	private statusBar?: vscode.StatusBarItem;
	private readonly emitter = new vscode.EventEmitter<RevChangeEvent>();
	/** Project dir shown by the status bar. */
	private statusDir?: string;

	readonly onDidChangeEvent = this.emitter.event;

	init(context: vscode.ExtensionContext, statusBar?: vscode.StatusBarItem): void {
		this.context = context;
		this.statusBar = statusBar;
	}

	list(projectDir: string): RevEntry[] {
		return listRevFiles(projectDir, (d) => fs.readdirSync(d));
	}

	private saved(projectDir: string): string | undefined {
		return this.context?.workspaceState.get<string>(key(projectDir));
	}

	/** Resolve without prompting. */
	peek(projectDir: string, explicit?: string): RevResolution {
		return resolveActiveRev({ explicit, saved: this.saved(projectDir), entries: this.list(projectDir) });
	}

	/** Resolve; when several `.rev` exist and none is chosen, asks (interactive) and saves the pick. */
	async resolve(projectDir: string, opts: { explicit?: string; interactive: boolean }): Promise<RevResolution> {
		const r = this.peek(projectDir, opts.explicit);
		if (r.reason !== "ask" || !opts.interactive) {
			return r;
		}
		const picked = await this.pick(projectDir, `Select the active .rev for ${path.basename(projectDir)}`);
		if (!picked) {
			return r;
		}
		await this.set(projectDir, picked);
		return { path: picked, reason: "saved" };
	}

	private async pick(projectDir: string, placeHolder: string): Promise<string | undefined> {
		const entries = this.list(projectDir);
		if (entries.length === 0) {
			return undefined;
		}
		const current = this.peek(projectDir).path?.toLowerCase();
		const item = await vscode.window.showQuickPick(
			entries.map((e) => ({ label: e.name, description: e.path.toLowerCase() === current ? "active" : undefined, path: e.path })),
			{ placeHolder },
		);
		return item?.path;
	}

	/** Saves the selection (the file must be one of the folder's `.rev`), notifies and updates the status bar. */
	async set(projectDir: string, revPath: string): Promise<boolean> {
		const hit = this.list(projectDir).find((e) => e.path.toLowerCase() === path.resolve(revPath).toLowerCase() || e.path.toLowerCase() === revPath.toLowerCase());
		if (!hit || !this.context) {
			return false;
		}
		await this.context.workspaceState.update(key(projectDir), hit.path);
		this.emitter.fire({ projectDir, revPath: hit.path });
		this.updateStatusBar();
		return true;
	}

	onDidChange(listener: (e: RevChangeEvent) => void): vscode.Disposable {
		return this.emitter.event(listener);
	}

	/** Status bar: shown while the workspace holds an iRite project (`main.src`). */
	async updateStatusBar(): Promise<void> {
		const bar = this.statusBar;
		if (!bar) {
			return;
		}
		const mains = await vscode.workspace.findFiles("**/main.src", "**/node_modules/**", 20);
		if (mains.length === 0) {
			bar.hide();
			return;
		}
		const active = vscode.window.activeTextEditor?.document.uri;
		let dir = path.dirname(mains[0].fsPath);
		if (active?.scheme === "file") {
			const near = mains.find((m) => active.fsPath.toLowerCase().startsWith(path.dirname(m.fsPath).toLowerCase() + path.sep));
			if (near) {
				dir = path.dirname(near.fsPath);
			}
		}
		this.statusDir = dir;
		const r = this.peek(dir);
		bar.text = r.path ? `$(file) ${path.basename(r.path)}` : "$(file) .rev";
		bar.tooltip = "Active .rev for iRite (click to change)";
		bar.show();
	}

	get currentStatusDir(): string | undefined {
		return this.statusDir;
	}

	async selectCommand(arg?: unknown): Promise<void> {
		const main = await locateMainSrc(arg);
		if (!main) {
			void vscode.window.showWarningMessage("iRite: no project found (main.src).");
			return;
		}
		const dir = path.dirname(main);
		if (this.list(dir).length === 0) {
			void vscode.window.showWarningMessage(`iRite: no .rev file in ${dir}.`);
			return;
		}
		const picked = await this.pick(dir, `Select the active .rev for ${path.basename(dir)}`);
		if (picked) {
			await this.set(dir, picked);
		}
	}
}

export const revSelection = new RevSelectionService();

export function registerRevSelection(context: vscode.ExtensionContext): void {
	const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
	statusBar.command = "irite.selectRev";
	revSelection.init(context, statusBar);
	const watcher = vscode.workspace.createFileSystemWatcher("**/*.rev");
	const refresh = (): void => void revSelection.updateStatusBar();
	context.subscriptions.push(
		statusBar,
		watcher,
		watcher.onDidCreate(refresh),
		watcher.onDidDelete(refresh),
		vscode.window.onDidChangeActiveTextEditor(refresh),
		vscode.commands.registerCommand("irite.selectRev", (arg?: unknown) => revSelection.selectCommand(arg)),
	);
	refresh();
}
