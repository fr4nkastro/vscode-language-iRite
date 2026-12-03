import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { fieldbusRaw, fieldbusSpecs, readFieldbusCards } from "../../src/rev/fieldbus";
import { freeHardwareSlots, planAddFieldbusCard } from "../../src/rev/fieldbusAdd";
import { parseRev } from "../../src/rev";

/** Real `.rev` files (read-only; only in-memory copies are used). Skipped unless FIELDBUS_ADD_DIR is set. */
const DIR = process.env.FIELDBUS_ADD_DIR;
const revs = (): Array<{ file: string; text: string }> =>
	DIR ? fs.readdirSync(DIR).filter((n) => n.endsWith(".rev")).map((n) => ({ file: path.join(DIR, n), text: fs.readFileSync(path.join(DIR, n)).toString("latin1") })) : [];
const config = (t: string): string[] => /<Config>([\s\S]*?)<\/Config>/.exec(t)![1].split("\n");

describe.skipIf(!DIR)("golden: add a fieldbus card to real .rev files", () => {
	it("finds at least one file with a free slot", () => {
		expect(revs().length).toBeGreaterThan(0);
	});

	it("changes only HARDWARE, the inserted default block and ConfigHash", () => {
		let checked = 0;
		for (const { file, text } of revs()) {
			const rev = parseRev(Buffer.from(text, "latin1").toString("utf8"));
			for (const slot of freeHardwareSlots(rev)) {
				const plan = planAddFieldbusCard(text, slot);
				const b = config(text);
				const a = config(plan.text);
				const isNew = (l: string) => new RegExp(`^FB\\.[A-Z0-9.]+#${slot}=`).test(l);
				const rest = a.filter((l) => !isNew(l));
				expect(rest.length, file).toBe(b.length);
				const diff = rest.flatMap((l, i) => (l === b[i] ? [] : [[b[i], l]]));
				const codes = rev.config.find((e) => e.key === "HARDWARE")!.value.split(",");
				codes[slot - 1] = "8";
				expect(diff, file).toEqual([[expect.stringMatching(/^HARDWARE=/), `HARDWARE=${codes.join(",")}\r`]]);
				expect(a.filter(isNew).length, file).toBe(plan.inserted);
				// everything outside <Config> except the ConfigHash value is byte-identical
				const strip = (t: string) => t.replace(/<Config>[\s\S]*?<\/Config>/, "").replace(/(<ConfigHash\s+value=")[^"]*/, "$1");
				expect(strip(plan.text), file).toBe(strip(text));
				expect(readConfigHash(plan.text), file).toBe(computeConfigHash(plan.text));
				const card = readFieldbusCards(parseRev(Buffer.from(plan.text, "latin1").toString("utf8"))).find((c) => c.slot === slot)!;
				expect(card.hardwareCode).toBe(8);
				for (const sp of fieldbusSpecs(card.keySet)) expect(fieldbusRaw(card, sp.key), `${file} ${sp.key}`).toBe(sp.default);
				const l = a;
				const first = l.findIndex(isNew);
				expect(/^(EDP\.|IQUBE\.UPDATE)/.test(l[first - 1]) || /^FB\./.test(l[first - 1]), `${file} position`).toBe(true);
				expect(l[first + plan.inserted]?.startsWith("STRM."), `${file} before STRM`).toBe(true);
				checked++;
			}
		}
		expect(checked).toBeGreaterThan(0);
	}, 60_000); // every free slot of every real .rev, each with full parse + two hashes
});
