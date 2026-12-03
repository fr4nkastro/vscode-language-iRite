// Pure message builders for commands without a panel (issue #27 S5/S6). No `vscode` imports.

const base = (p: string): string => p.split(/[\\/]/).pop() ?? p;

export function regenerateConfirm(revPath: string, targetPath: string): { message: string; detail: string } {
	const rev = base(revPath);
	const target = base(targetPath);
	return {
		message: `Regenerate ${target} from ${rev}?`,
		detail: `${target} is replaced with the file generated from ${rev}. A backup of the previous file is kept next to it.`,
	};
}

export function docsResultMessage(written: number, skipped: string[], revPath: string | undefined): string {
	const from = revPath ? ` from ${base(revPath)}` : " (no .rev file found)";
	let msg = `iRite: generated ${written} documentation file(s) in docs/generated/${from}.`;
	if (skipped.length > 0) {
		msg += ` Skipped ${skipped.length} hand-written file(s) without the generated marker: ${skipped.join(", ")}.`;
	}
	return msg;
}

export function saveConfirmWarning(text: string, revPath: string): string {
	return `Saving writes to ${base(revPath)}. ${text}`;
}
