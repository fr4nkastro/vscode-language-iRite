// Pure helpers shared by the preview and call map panels for the `.rev` dropdown (issue #27).
import { parseSelectRevMessage, renderRevSelect, REV_SELECT_SCRIPT, type RevEntry } from "../revselect/revSelection";

export interface RevSelectOption {
	entries: RevEntry[];
	selected?: string;
	labels?: Record<string, string>;
}

/** Dropdown markup plus its script as a separate nonce script element; empty string when not requested. */
export function revSelectBlock(opt: RevSelectOption | undefined, nonce: string): { html: string; script: string } {
	if (!opt) {
		return { html: "", script: "" };
	}
	return {
		html: renderRevSelect(opt.entries, opt.selected, opt.labels),
		script: `<script nonce="${nonce}">${REV_SELECT_SCRIPT}</script>`,
	};
}

/** The listed `.rev` path chosen by a valid `selectRev` message, else undefined (unlisted paths are rejected). */
export function selectedRevFromMessage(msg: unknown, entries: RevEntry[]): string | undefined {
	const m = parseSelectRevMessage(msg);
	if (!m) {
		return undefined;
	}
	const key = m.path.toLowerCase();
	return entries.find((e) => e.path.toLowerCase() === key)?.path;
}
