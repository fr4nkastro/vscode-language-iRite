import { describe, expect, it } from "vitest";
import { fieldbusCardConfig } from "../../src/fieldbus/cardConfig";
import { inferFieldbusMap } from "../../src/fieldbus";
import { readFieldbusCards } from "../../src/rev/fieldbus";
import { parseRev } from "../../src/rev";
import { V308_LINES, revFixture, v310Lines } from "../rev/fieldbusFixtures";

const card = (text: string) => readFieldbusCards(parseRev(Buffer.from(text, "latin1").toString("utf8")))[0];
const v310 = (over: Record<string, string> = {}) => card(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3, over) }));

describe("fieldbusCardConfig", () => {
	it("maps swap NONE/WORD/BYTE/BOTH to SwapMode", () => {
		const swaps = (["NONE", "WORD", "BYTE", "BOTH"] as const).map((s) => fieldbusCardConfig(v310({ "FB.BYTESWAP": s })).config.swap);
		expect(swaps).toEqual(["None", "Word", "Byte", "Both"]);
	});

	it("maps types, never sizes: raw sizes returned with an UNCONFIRMED warning", () => {
		const m = fieldbusCardConfig(v310({ "FB.INPUT.TYPE": "INT16", "FB.INPUT.SIZE": "4", "FB.OUTPUT.TYPE": "UINT32", "FB.OUTPUT.SIZE": "20" }));
		expect(m.config).toEqual({ swap: "Byte", inputType: "int16", outputType: "int32" });
		expect(m.config).not.toHaveProperty("outputSize");
		expect(m.config).not.toHaveProperty("inputSize");
		expect(m.sizes).toEqual({ input: { type: "INT16", size: 4 }, output: { type: "UINT32", size: 20 } });
		expect(m.warnings.filter((w) => w.includes("UNCONFIRMED"))).toHaveLength(2);
		expect(m.warnings.join("\n")).toContain("FB.OUTPUT.SIZE 20 (UINT32) not applied");
	});

	it("types without a register representation are not mapped (warning); non-IRITE format warns", () => {
		const m = fieldbusCardConfig(v310({ "FB.DATAFORMAT": "STANDARD", "FB.INPUT.TYPE": "UINT64" }));
		expect(m.config.inputType).toBeUndefined();
		expect(m.warnings.join("\n")).toContain("UINT64 has no register representation");
		expect(m.warnings.join("\n")).toContain("FB.DATAFORMAT is STANDARD");
	});

	it("v308: swap only, size in bytes not applied", () => {
		const m = fieldbusCardConfig(card(revFixture({ fb: V308_LINES.map((l) => (l.startsWith("FB.BYTESWAP") ? "FB.BYTESWAP#3=BOTH" : l)) })));
		expect(m.config).toEqual({ swap: "Both" });
		expect(m.sizes).toEqual({ bytes: 0 });
		expect(m.warnings.join("\n")).toContain("v308");
	});

	it("the mapped config is accepted by inferFieldbusMap", () => {
		const project = { constants: [], routines: [], arrayTypes: [] } as never;
		expect(inferFieldbusMap(project, fieldbusCardConfig(v310()).config).ports).toEqual([]);
	});
});
