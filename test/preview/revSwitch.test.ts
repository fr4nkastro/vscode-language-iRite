import { describe, expect, it } from "vitest";
import { parseRev } from "../../src/rev";
import { buildScreenView } from "../../src/preview/screenModel";
import { renderScreensHtml } from "../../src/preview/screenHtml";
import { selectedRevFromMessage } from "../../src/preview/revSwitch";
import { renderCallMapHtml } from "../../src/callmap/callMapHtml";
import { buildCallGraph } from "../../src/callmap/callGraph";
import { buildSystemContext } from "../../src/callmap/callContext";
import { loadIriteProject } from "../../src/irite";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";

const entries = [
	{ name: "main.rev", path: "/p/main.rev" },
	{ name: "b.rev", path: "/p/b.rev" },
];

describe("selectedRevFromMessage", () => {
	it("accepts a valid selectRev for a listed file (case-insensitive) and returns the listed path", () => {
		expect(selectedRevFromMessage({ type: "selectRev", path: "/P/B.REV" }, entries)).toBe("/p/b.rev");
	});
	it("rejects unlisted paths, malformed and other messages", () => {
		expect(selectedRevFromMessage({ type: "selectRev", path: "/p/evil.rev" }, entries)).toBeUndefined();
		expect(selectedRevFromMessage({ type: "selectRev", path: 3 }, entries)).toBeUndefined();
		expect(selectedRevFromMessage({ type: "state" }, entries)).toBeUndefined();
		expect(selectedRevFromMessage(null, entries)).toBeUndefined();
	});
});

describe("preview HTML dropdown", () => {
	const base = { cspSource: "x:", nonce: "N", imageUri: () => undefined, title: "T" };
	const view = buildScreenView(parseRev(""));
	it("renders the dropdown with the selected file and the script", () => {
		const html = renderScreensHtml(view, { ...base, revSelect: { entries, selected: "/p/b.rev" } });
		expect(html).toContain('<select id="revSelect"');
		expect(html).toMatch(/<option value="\/p\/b\.rev" selected>/);
		expect(html).toContain("selectRev");
	});
	it("single .rev: still shows the dropdown; without option nothing changes", () => {
		const one = renderScreensHtml(view, { ...base, revSelect: { entries: [entries[0]], selected: entries[0].path } });
		expect(one).toContain('<option value="/p/main.rev" selected>');
		expect(renderScreensHtml(view, base)).not.toContain("revSelect");
	});
});

describe("call map HTML dropdown", () => {
	const dir = resolve(__dirname, "../fixtures/callmap");
	const read = (p: string): string | undefined => {
		try {
			return readFileSync(p, "utf8");
		} catch {
			return undefined;
		}
	};
	const graph = buildCallGraph(loadIriteProject(join(dir, "main.src"), read), dir);
	const context = buildSystemContext(graph, "demo");
	const o = { cspSource: "v:", nonce: "N", title: "t" };
	it("renders the dropdown with the selected file", () => {
		const html = renderCallMapHtml({ graph, context }, { ...o, revSelect: { entries, selected: "/p/b.rev" } });
		expect(html).toContain('<select id="revSelect"');
		expect(html).toMatch(/<option value="\/p\/b\.rev" selected>/);
		expect(html).toContain("selectRev");
	});
	it("without the option the page is unchanged", () => {
		expect(renderCallMapHtml({ graph, context }, o)).not.toContain("revSelect");
	});
});
