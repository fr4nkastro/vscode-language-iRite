import { describe, expect, it } from "vitest";
import { compareSizeWithMap, fieldbusCardConfig } from "../../src/fieldbus/cardConfig";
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

	it("maps types, never sizes: raw sizes returned, the unit is reported as an info message", () => {
		const m = fieldbusCardConfig(v310({ "FB.INPUT.TYPE": "INT16", "FB.INPUT.SIZE": "4", "FB.OUTPUT.TYPE": "UINT32", "FB.OUTPUT.SIZE": "20" }));
		expect(m.config).toEqual({ swap: "Byte", inputType: "int16", outputType: "int32" });
		expect(m.config).not.toHaveProperty("outputSize");
		expect(m.config).not.toHaveProperty("inputSize");
		expect(m.sizes).toEqual({ input: { type: "INT16", size: 4 }, output: { type: "UINT32", size: 20 } });
		const sizeMsgs = m.messages.filter((x) => x.code === "size-unit-unconfirmed");
		expect(sizeMsgs.map((x) => x.severity)).toEqual(["info", "info"]);
		expect(sizeMsgs[1].text).toBe(
			"slot 3: FB.OUTPUT.SIZE=20 (UINT32) is not used for the bounds check because its unit is unconfirmed; the card setting itself is unchanged",
		);
		expect(m.warnings.join(" ")).not.toContain("SIZE");
		expect(m.warnings).toEqual(m.messages.filter((x) => x.severity === "warning").map((x) => x.text));
	});

	it("reports both size interpretations per side without choosing one", () => {
		const m = fieldbusCardConfig(v310({ "FB.INPUT.TYPE": "INT16", "FB.INPUT.SIZE": "4", "FB.OUTPUT.TYPE": "INT32", "FB.OUTPUT.SIZE": "20" }));
		expect(m.sizeInterpretations).toEqual([
			{ side: "input", type: "INT16", size: 4, asElements: { elements: 4, registers: 4 }, asRegisters: { elements: 4, registers: 4 } },
			{ side: "output", type: "INT32", size: 20, asElements: { elements: 20, registers: 40 }, asRegisters: { elements: 10, registers: 20 } },
		]);
		const info = m.messages.find((x) => x.code === "size-interpretations" && x.text.includes("OUTPUT"))!;
		expect(info.severity).toBe("info");
		expect(info.text).toContain("20 elements = 40 registers");
		expect(info.text).toContain("20 registers = 10 elements");
		expect(info.text).toContain("neither is chosen");
	});

	it("types without a register representation are not mapped (warning); non-IRITE format warns", () => {
		const m = fieldbusCardConfig(v310({ "FB.DATAFORMAT": "STANDARD", "FB.INPUT.TYPE": "UINT64" }));
		expect(m.config.inputType).toBeUndefined();
		expect(m.warnings.join("\n")).toContain("UINT64 has no register representation");
		expect(m.warnings.join("\n")).toContain("FB.DATAFORMAT is STANDARD");
	});

	it("v308: swap only, FB.SIZE in bytes is reported as info and not used", () => {
		const m = fieldbusCardConfig(card(revFixture({ fb: V308_LINES.map((l) => (l.startsWith("FB.BYTESWAP") ? "FB.BYTESWAP#3=BOTH" : l)) })));
		expect(m.config).toEqual({ swap: "Both" });
		expect(m.sizes).toEqual({ bytes: 0 });
		const text = m.messages.map((x) => x.text).join(" | ");
		expect(text).toContain("v308");
		expect(text).not.toMatch(/not applied/);
		expect(m.messages.every((x) => x.severity === "info")).toBe(true);
		expect(m.warnings).toEqual([]);
		expect(m.sizeInterpretations).toEqual([]);
	});

	it("the mapped config is accepted by inferFieldbusMap", () => {
		const project = { constants: [], routines: [], arrayTypes: [] } as never;
		expect(inferFieldbusMap(project, fieldbusCardConfig(v310()).config).ports).toEqual([]);
	});

	it("compareSizeWithMap: consistency of each interpretation against the inferred span", () => {
		const interps = fieldbusCardConfig(v310({ "FB.OUTPUT.TYPE": "INT32", "FB.OUTPUT.SIZE": "20", "FB.INPUT.TYPE": "INT32", "FB.INPUT.SIZE": "4" })).sizeInterpretations;
		const mk = (direction: "toMaster" | "fromMaster", slots: number[]) => ({
			port: 1, direction, api: direction === "toMaster" ? "SetImage" : "GetImage", imageSize: 32, warnings: [], messages: [],
			entries: slots.map((slot) => ({ name: `s${slot}`, slot, valueType: "int32", registers: { first: undefined, count: 2 }, sourceExpr: "", location: { file: "", line: 0 }, evidence: [] })),
		}) as never;
		const out = compareSizeWithMap(interps, mk("toMaster", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({
			side: "output",
			span: { slots: 10, registers: 20 },
			asElements: { capacityRegisters: 40, spareRegisters: 20, status: "spare" },
			asRegisters: { capacityRegisters: 20, spareRegisters: 0, status: "fits" },
		});
		expect(out[0].message.severity).toBe("info");
		expect(out[0].message.text).toContain("as elements");
		expect(out[0].message.text).toContain("as registers");
		const inp = compareSizeWithMap(interps, mk("fromMaster", [1, 2, 3]));
		expect(inp[0]).toMatchObject({
			side: "input",
			asElements: { capacityRegisters: 8, spareRegisters: 2, status: "spare" },
			asRegisters: { capacityRegisters: 4, spareRegisters: -2, status: "overflow" },
		});
	});
});
