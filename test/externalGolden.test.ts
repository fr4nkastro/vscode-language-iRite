import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { externalDir } from "./externalGolden";

const ROOT = __dirname;
const SELF = new Set(["externalGolden.test.ts", "externalGolden.ts"]);

function testSources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) return name === "fixtures" ? [] : testSources(p);
		return /\.ts$/.test(name) && !SELF.has(name) ? [p] : [];
	});
}

describe("external golden data is opt-in", () => {
	const saved = process.env.IRI_GOLDEN_DIR;
	afterEach(() => {
		if (saved === undefined) delete process.env.IRI_GOLDEN_DIR;
		else process.env.IRI_GOLDEN_DIR = saved;
	});

	it("externalDir is undefined when its variable is unset or empty", () => {
		delete process.env.IRI_GOLDEN_DIR;
		expect(externalDir("IRI_GOLDEN_DIR")).toBeUndefined();
		process.env.IRI_GOLDEN_DIR = "";
		expect(externalDir("IRI_GOLDEN_DIR")).toBeUndefined();
	});

	it("externalDir returns the variable's value when set", () => {
		process.env.IRI_GOLDEN_DIR = "/some/where";
		expect(externalDir("IRI_GOLDEN_DIR")).toBe("/some/where");
	});

	it("no test reads a directory outside the repo by default", () => {
		const offenders = testSources(ROOT).filter((p) => {
			const t = readFileSync(p, "utf8");
			return /process\.env\.[A-Z_]+\s*\?\?/.test(t) || /Documents[\\/]+localdev/.test(t) || /\.cache\/gentle-tasks/.test(t);
		});
		expect(offenders.map((p) => relative(ROOT, p))).toEqual([]);
	});
});
