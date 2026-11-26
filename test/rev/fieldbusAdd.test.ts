import { describe, expect, it } from "vitest";
import { computeConfigHash, readConfigHash } from "../../src/rev/configHash";
import { FIELDBUS_V310_KEYS, FIELDBUS_V308_KEYS, fieldbusRaw, readFieldbusCards } from "../../src/rev/fieldbus";
import { freeHardwareSlots, planAddFieldbusCard, saveFieldbusAddCard } from "../../src/rev/fieldbusAdd";
import { FieldbusSaveError } from "../../src/rev/fieldbusSave";
import { parseRev } from "../../src/rev";
import { revFixture, v310Lines } from "./fieldbusFixtures";

const buf = (t: string) => Buffer.from(t, "latin1");
const cfgLines = (t: string) => /<Config>([\s\S]*?)<\/Config>/.exec(t)![1].split("\n");
const PORTS = ["EDP.ALIAS#1=Port1", "IQUBE.UPDATE#1=30HZ"];
const TAIL = ["STRM.STREAM#1=1", "WDGT#1=4,0,0,10,10,Hi"];
const v308 = (o: Partial<Parameters<typeof revFixture>[0]> = {}) => revFixture({ hardware: "0,0,0,0,0,0", fb: [], after: [...PORTS, ...TAIL], ...o });
const v310 = (o: Partial<Parameters<typeof revFixture>[0]> = {}) => v308({ assembly: "rev1280.v310.dll", ...o });
const block = (specs: readonly { key: string; default: string }[], slot: number) => specs.map((sp) => `${sp.key}#${slot}=${sp.default}\r`);

/** Differences between two Configs: changed lines as `old => new`, inserted FB lines of `slot` as `+line`. */
function onlyAdded(before: string, after: string, slot: number): string[] {
	const b = cfgLines(before);
	const a = cfgLines(after);
	const added = a.filter((l) => new RegExp(`^FB\\.[A-Z0-9.]+#${slot}=`).test(l) && !b.includes(l));
	const rest = a.filter((l) => !added.includes(l));
	expect(rest.length).toBe(b.length);
	return [...rest.flatMap((l, i) => (l === b[i] ? [] : [`${b[i]} => ${l}`])), ...added.map((l) => `+${l}`)];
}

describe("planAddFieldbusCard: positions and content", () => {
	it("v308 without FB blocks: HARDWARE slot 0 -> 8, 5 default lines after the last EDP/IQUBE.UPDATE and before STRM", () => {
		const t = v308();
		const plan = planAddFieldbusCard(t, 3);
		const out = plan.text;
		const l = cfgLines(out);
		expect(l).toContain("HARDWARE=0,0,8,0,0,0\r");
		const i = l.indexOf("IQUBE.UPDATE#1=30HZ\r");
		expect(l.slice(i + 1, i + 6)).toEqual(block(FIELDBUS_V308_KEYS, 3));
		expect(l[i + 6]).toBe("STRM.STREAM#1=1\r");
		expect(plan.keySet).toBe("v308");
		expect(plan.inserted).toBe(5);
		expect(onlyAdded(t, out, 3)).toEqual(["HARDWARE=0,0,0,0,0,0\r => HARDWARE=0,0,8,0,0,0\r", ...block(FIELDBUS_V308_KEYS, 3).map((x) => `+${x}`)]);
	});

	it("v310: 42 default lines in model order; ConfigHash valid and changed; BOM and CRLF kept", () => {
		const t = v310();
		const out = planAddFieldbusCard(t, 6).text;
		const l = cfgLines(out);
		const i = l.indexOf("IQUBE.UPDATE#1=30HZ\r");
		expect(l.slice(i + 1, i + 43)).toEqual(block(FIELDBUS_V310_KEYS, 6));
		expect(l[i + 43]).toBe("STRM.STREAM#1=1\r");
		expect(readConfigHash(out)).toBe(computeConfigHash(out));
		expect(readConfigHash(out)).not.toBe(readConfigHash(t));
		expect(out.startsWith("\u00EF\u00BB\u00BF")).toBe(true);
		expect(out.split("\n").every((x, k, a) => k === a.length - 1 || x.endsWith("\r"))).toBe(true);
	});

	it("round trip: the reader returns the card with every default value and HARDWARE code 8", () => {
		for (const [t, specs, ks] of [[v308(), FIELDBUS_V308_KEYS, "v308"], [v310(), FIELDBUS_V310_KEYS, "v310"]] as const) {
			const out = planAddFieldbusCard(t, 4);
			const cards = readFieldbusCards(parseRev(out.text));
			expect(cards).toHaveLength(1);
			expect(cards[0]).toMatchObject({ slot: 4, keySet: ks, hardwareCode: 8 });
			for (const sp of specs) expect(fieldbusRaw(cards[0], sp.key)).toBe(sp.default);
			expect(cards[0].keys).toHaveLength(specs.length);
			expect(out.cards).toEqual(cards);
			expect(out.bytes.toString("latin1")).toBe(out.text);
		}
	});

	it("key set comes from ChildAssembly (v309 -> v310, other -> v308)", () => {
		expect(planAddFieldbusCard(v308({ assembly: "rev1280.v309.dll" }), 1).keySet).toBe("v310");
		expect(planAddFieldbusCard(v308({ assembly: "other.dll" }), 1).keySet).toBe("v308");
	});

	it("with existing FB blocks keeps ascending slot order (before, between, after)", () => {
		const fb = [...v310Lines(3), ...v310Lines(5)];
		const base = v310({ hardware: "0,0,8,0,8,0", fb });
		const order = (t: string) => cfgLines(t).filter((x) => /^FB\.DATAFORMAT#/.test(x)).map((x) => x.split("=")[0]);
		expect(order(planAddFieldbusCard(base, 1).text)).toEqual(["FB.DATAFORMAT#1", "FB.DATAFORMAT#3", "FB.DATAFORMAT#5"]);
		expect(order(planAddFieldbusCard(base, 4).text)).toEqual(["FB.DATAFORMAT#3", "FB.DATAFORMAT#4", "FB.DATAFORMAT#5"]);
		expect(order(planAddFieldbusCard(base, 6).text)).toEqual(["FB.DATAFORMAT#3", "FB.DATAFORMAT#5", "FB.DATAFORMAT#6"]);
		const out = planAddFieldbusCard(base, 4).text;
		expect(cfgLines(out).filter((x) => /^FB\./.test(x)).map((x) => x.match(/#(\d)/)![1]).join("")).toBe("3".repeat(42) + "4".repeat(42) + "5".repeat(42));
		const cards = readFieldbusCards(parseRev(out));
		expect(cards.map((c) => [c.slot, c.hardwareCode])).toEqual([[3, 8], [4, 8], [5, 8]]);
		expect(cards[0].keys.map((k) => k.value)).toEqual(readFieldbusCards(parseRev(base))[0].keys.map((k) => k.value));
	});

	it("fallbacks: only STRM -> before STRM; only EDP/IQUBE -> after the last; neither -> after HARDWARE", () => {
		const onlyStrm = planAddFieldbusCard(v308({ after: TAIL }), 2).text;
		let l = cfgLines(onlyStrm);
		expect(l.indexOf("FB.SIZE#2=0\r")).toBe(l.indexOf("STRM.STREAM#1=1\r") - 3);
		const onlyPorts = planAddFieldbusCard(v308({ after: [...PORTS, "WDGT#1=4,0,0,10,10,Hi"] }), 2).text;
		l = cfgLines(onlyPorts);
		expect(l[l.indexOf("IQUBE.UPDATE#1=30HZ\r") + 1]).toBe("FB.BYTESWAP#2=NONE\r");
		const neither = planAddFieldbusCard(v308({ after: ["WDGT#1=4,0,0,10,10,Hi"] }), 2).text;
		l = cfgLines(neither);
		expect(l[l.indexOf("HARDWARE=0,8,0,0,0,0\r") + 1]).toBe("FB.BYTESWAP#2=NONE\r");
	});

	it("LF-only Config stays LF; a Config whose last line has no newline stays valid", () => {
		const lf = planAddFieldbusCard(v308({ crlf: false }), 1).text;
		expect(cfgLines(lf).join("\n")).not.toContain("\r");
		expect(lf).toContain("FB.SIZE#1=0\nFB.DVCNET#1=63\n");
		const cut = v308({ before: ["SC.ALIAS#1=S"], after: [] }).replace(/HARDWARE=0,0,0,0,0,0\r\n<\/Config>/, "HARDWARE=0,0,0,0,0,0</Config>");
		expect(cut).toContain("HARDWARE=0,0,0,0,0,0</Config>");
		const out = planAddFieldbusCard(cut, 1).text;
		expect(readFieldbusCards(parseRev(out))[0].keys).toHaveLength(5);
		expect(out).toMatch(/FB\.PRFBUS#1=126<\/Config>/);
	});

	it("other bytes are untouched (XML-escaped lines, non-ASCII, a single-space value elsewhere)", () => {
		const t = v308({ before: ["SC.ALIAS#1=Caf\u00C3\u00A9 &amp; &lt;x&gt;", "SKT.TEXT#1= "] });
		const out = planAddFieldbusCard(t, 5).text;
		expect(onlyAdded(t, out, 5)).toHaveLength(1 + 5);
		expect(out).toContain("SC.ALIAS#1=Caf\u00C3\u00A9 &amp; &lt;x&gt;\r\nSKT.TEXT#1= \r\n");
	});
});

describe("planAddFieldbusCard: refusals leave the text unchanged", () => {
	const refuses = (t: string, slot: number, re: RegExp) => {
		const before = t;
		expect(() => planAddFieldbusCard(t, slot)).toThrow(FieldbusSaveError);
		expect(() => planAddFieldbusCard(t, slot)).toThrow(re);
		expect(t).toBe(before);
	};

	it("an occupied slot (any non-zero code) is never replaced", () => {
		const t = v310({ hardware: "3,5,8,0,0,0", fb: v310Lines(3) });
		refuses(t, 3, /slot 3 .*code 8/i);
		refuses(t, 1, /slot 1 .*code 3/i);
		refuses(v308({ hardware: "0,0,9,0,0,0" }), 3, /code 9/);
	});

	it("out-of-range or non-integer slot", () => {
		for (const s of [0, 7, -1, 1.5, NaN]) refuses(v308(), s, /slot must be an integer from 1 to 6/i);
	});

	it("missing or malformed HARDWARE", () => {
		refuses(v308().replace(/HARDWARE=0,0,0,0,0,0\r\n/, ""), 1, /HARDWARE.*missing/i);
		refuses(v308({ hardware: "0,0,0" }), 1, /HARDWARE.*six/i);
		refuses(v308({ hardware: "0,0,x,0,0,0" }), 1, /HARDWARE.*six/i);
		refuses(v308().replace(/(<Config>)/, "$1HARDWARE=0,0,0,0,0,0\r\n"), 1, /more than one/i);
	});

	it("leftover FB lines of a free slot, or a file without a single Config", () => {
		refuses(v308({ fb: ["FB.SIZE#2=0"] }), 2, /already has FB\.\* lines/i);
		refuses("<Indicator></Indicator>", 1, /Config/);
	});
});

describe("freeHardwareSlots", () => {
	it("lists the slots whose code is 0, none when HARDWARE is absent or malformed", () => {
		expect(freeHardwareSlots(parseRev(v308({ hardware: "3,0,8,0,0,5" })))).toEqual([2, 4, 5]);
		expect(freeHardwareSlots(parseRev(v308({ hardware: "1,2,3,4,5,6" })))).toEqual([]);
		expect(freeHardwareSlots(parseRev(v308({ hardware: "0,0" })))).toEqual([]);
		expect(freeHardwareSlots(parseRev(v308().replace(/HARDWARE=[^\r]*\r\n/, "")))).toEqual([]);
	});
});

describe("saveFieldbusAddCard workflow", () => {
	const t = v308();
	const mk = (disk: { b: Buffer }, log: string[], confirm = true) => ({
		read: () => disk.b,
		confirm: async () => (log.push("confirm"), confirm),
		backup: () => void log.push("backup"),
		write: (b: Buffer) => { log.push("write"); disk.b = b; },
	});

	it("order: confirm, backup, write; returns the cards including the new one", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		const cards = await saveFieldbusAddCard(buf(t), 2, mk(disk, log));
		expect(log).toEqual(["confirm", "backup", "write"]);
		expect(cards!.map((c) => c.slot)).toEqual([2]);
		expect(readConfigHash(disk.b.toString("latin1"))).toBe(computeConfigHash(disk.b.toString("latin1")));
	});

	it("declined confirmation writes nothing", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		expect(await saveFieldbusAddCard(buf(t), 2, mk(disk, log, false))).toBeUndefined();
		expect(log).toEqual(["confirm"]);
		expect(disk.b.equals(buf(t))).toBe(true);
	});

	it("stale file, unexpected ConfigHash and occupied slot are refused before confirm/backup/write", async () => {
		const log: string[] = [];
		await expect(saveFieldbusAddCard(buf(t), 2, mk({ b: buf(t + " ") }, log))).rejects.toThrow(/changed on disk/);
		await expect(saveFieldbusAddCard(buf(t), 2, mk({ b: buf(t) }, log), { expectedConfigHash: "1 2 " })).rejects.toThrow(/expected value/);
		const occupied = v308({ hardware: "0,8,0,0,0,0" });
		await expect(saveFieldbusAddCard(buf(occupied), 2, mk({ b: buf(occupied) }, log))).rejects.toThrow(/slot 2/i);
		expect(log).toEqual([]);
	});

	it("a file that changes during the confirmation aborts before the backup; a bad readback reports restore", async () => {
		const disk = { b: buf(t) };
		const log: string[] = [];
		await expect(saveFieldbusAddCard(buf(t), 2, { ...mk(disk, log), confirm: async () => { disk.b = buf(t + " "); return true; } })).rejects.toThrow(/changed on disk/);
		expect(log).toEqual([]);
		const d2 = { b: buf(t) };
		await expect(saveFieldbusAddCard(buf(t), 2, { ...mk(d2, log), write: () => { log.push("write"); } })).rejects.toThrow(/restore the backup/);
	});
});
