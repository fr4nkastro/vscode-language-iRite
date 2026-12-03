/** Pure `.rev` dropdown shared by the Fieldbus Suite and the ERD panels (issue #27). No `vscode` imports. */
import { parseRev } from '../rev';
import { readFieldbusCards } from '../rev/fieldbus';
import { renderRevSelect, REV_SELECT_SCRIPT } from '../revselect/revSelection';
import type { RevEntry } from '../revselect/revSelection';

/** `fieldbus: slot 1` / `fieldbus: slots 1, 3` / `no fieldbus card`. */
export function fieldbusSlotsLabel(slots: readonly number[]): string {
	const s = [...new Set(slots)].sort((a, b) => a - b);
	if (s.length === 0) return 'no fieldbus card';
	return `fieldbus: ${s.length === 1 ? 'slot' : 'slots'} ${s.join(', ')}`;
}

/** Label per entry path; a file that cannot be read or parsed is `unreadable`. */
export function buildFieldbusLabels(entries: readonly RevEntry[], read: (file: string) => Buffer | string): Record<string, string> {
	const labels: Record<string, string> = {};
	for (const e of entries) {
		try {
			const raw = read(e.path);
			const text = typeof raw === 'string' ? raw : raw.toString('utf8');
			labels[e.path] = fieldbusSlotsLabel(readFieldbusCards(parseRev(text)).map(c => c.slot));
		} catch {
			labels[e.path] = 'unreadable';
		}
	}
	return labels;
}

/** Contents of the container; sent in a `revList` message when the list changes. */
export function renderRevPickerInner(entries: readonly RevEntry[], selected?: string, labels?: Record<string, string>): string {
	return `<label>Active .rev ${renderRevSelect([...entries], selected, labels)}</label>`;
}

/** Container holding the dropdown. */
export function renderRevPicker(entries: readonly RevEntry[], selected?: string, labels?: Record<string, string>): string {
	return `<div id="revSelectBox" class="rev-picker">${renderRevPickerInner(entries, selected, labels)}</div>`;
}

/** Webview script: binds the dropdown; reacts to `revList` (new list HTML) and `revSelectReset` (selection declined). */
export const REV_PICKER_SCRIPT =
	"(function(){var bind=function(){" + REV_SELECT_SCRIPT + "};bind();window.addEventListener('message',function(e){var m=e.data;if(!m||typeof m!=='object')return;var b=document.getElementById('revSelectBox');if(!b)return;if(m.type==='revList'&&typeof m.html==='string'){b.innerHTML=m.html;bind();}else if(m.type==='revSelectReset'&&typeof m.path==='string'){var s=document.getElementById('revSelect');if(s)s.value=m.path;}});})();";

/** A `.rev` file Uri passed to a command (Explorer context menu / custom editor) is the explicit choice. */
export function explicitRevArg(arg: unknown): string | undefined {
	const f = (arg as { fsPath?: unknown } | undefined | null)?.fsPath;
	return typeof f === 'string' && /\.rev$/i.test(f) ? f : undefined;
}
