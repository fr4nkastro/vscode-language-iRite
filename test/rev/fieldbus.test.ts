import { describe, expect, it } from "vitest";
import {
	FIELDBUS_V310_KEYS, checkFieldbusEdits, fieldbusRaw, fieldbusSettings, isIpv4, normalizeFieldbusSize, normalizeFieldbusSizeV308, readFieldbusCards,
} from "../../src/rev/fieldbus";
import { parseRev } from "../../src/rev";
import { V308_LINES, revFixture, v310Lines } from "./fieldbusFixtures";

const read = (text: string) => readFieldbusCards(parseRev(Buffer.from(text, "latin1").toString("utf8")));
const v308 = () => read(revFixture({ fb: V308_LINES }))[0];
const v310 = (over: Record<string, string> = {}) => read(revFixture({ assembly: "rev1280.v310.dll", fb: v310Lines(3, over) }))[0];

describe("readFieldbusCards", () => {
	it("reads a v308 slot with 5 keys, BOM and CRLF", () => {
		const cards = read(revFixture({ fb: V308_LINES }));
		expect(cards).toHaveLength(1);
		expect(cards[0]).toMatchObject({ slot: 3, keySet: "v308", keySetSource: "keys", hardwareCode: 8 });
		expect(cards[0].keys.map(({ key, value }) => `${key}=${value}`)).toEqual(["FB.BYTESWAP=NONE", "FB.DATAFORMAT=STANDARD", "FB.SIZE=0", "FB.DVCNET=63", "FB.PRFBUS=126"]);
		expect(fieldbusSettings(cards[0])).toMatchObject({ keySet: "v308", sizeBytes: 0, deviceNetNode: 63, profibusNode: 126, byteSwap: "NONE", dataFormat: "STANDARD" });
	});

	it("reads a v310 slot: 42 keys in order, verbatim values (single space, entities decoded)", () => {
		const c = v310();
		expect(c.keySet).toBe("v310");
		expect(c.keys.map(({ key }) => key)).toEqual(FIELDBUS_V310_KEYS.map((s) => s.key));
		expect(c.keys).toHaveLength(42);
		expect(fieldbusRaw(c, "FB.PROFIBUS.SERIALNUMBER")).toBe(" ");
		expect(fieldbusRaw(c, "FB.PRODUCTNAME")).toBe("Card & <x>");
		expect(fieldbusSettings(c)).toMatchObject({
			dataFormat: "IRITE", byteSwap: "BYTE", dhcp: "OFF", ipAddress: "0.0.0.0", subnetMask: "255.255.255.0",
			input: { name: "Input Data", type: "INT32", size: 12 }, output: { name: "Output Data", type: "INT32", size: 12 },
			deviceNetNode: 63, profibusNode: 126, s2Redundancy: "OFF",
		});
	});

	it("falls back to ChildAssembly when only shared keys are present, then to the default", () => {
		const shared = ["FB.BYTESWAP#2=WORD", "FB.DATAFORMAT#2=STANDARD"];
		expect(read(revFixture({ assembly: "rev1280.v309.dll", fb: shared }))[0]).toMatchObject({ keySet: "v310", keySetSource: "childAssembly" });
		expect(read(revFixture({ assembly: "rev1280.v308.dll", fb: shared }))[0]).toMatchObject({ keySet: "v308", keySetSource: "childAssembly" });
		expect(read(revFixture({ assembly: "other", fb: shared }))[0]).toMatchObject({ keySet: "v308", keySetSource: "default" });
	});

	it("reads several slots ascending; no FB lines means no cards; slot out of 1..6 is ignored", () => {
		const two = read(revFixture({ hardware: "8,0,8,0,0,0", fb: [...V308_LINES.map((l) => l.replace("#3", "#1")), ...V308_LINES, "FB.SIZE#9=4"] }));
		expect(two.map(({ slot }) => slot)).toEqual([1, 3]);
		expect(read(revFixture({ fb: [] }))).toEqual([]);
	});

	it("missing keys read as the model default", () => {
		const c = read(revFixture({ fb: ["FB.SIZE#3=8"] }))[0];
		expect(fieldbusSettings(c)).toMatchObject({ sizeBytes: 8, deviceNetNode: 63, profibusNode: 126, byteSwap: "NONE" });
	});
});

describe("validation helpers", () => {
	it("isIpv4", () => {
		for (const ok of ["0.0.0.0", "255.255.255.0", "192.168.001.10"]) expect(isIpv4(ok)).toBe(true);
		for (const bad of ["", "1.2.3", "1.2.3.4.5", "256.0.0.1", "a.b.c.d", "1.2.3.1000", " 1.2.3.4"]) expect(isIpv4(bad)).toBe(false);
	});

	it("size rule: round up to the multiple then clamp; unparseable or <1 becomes the multiple", () => {
		expect(normalizeFieldbusSize("INT32", 12)).toEqual({ value: 12 });
		expect(normalizeFieldbusSize("INT32", "33").value).toBe(32);
		expect(normalizeFieldbusSize("INT16", 5)).toMatchObject({ value: 6 });
		expect(normalizeFieldbusSize("INT16", 5).warning).toContain("6");
		expect(normalizeFieldbusSize("INT16", 100).value).toBe(64);
		expect(normalizeFieldbusSize("UINT8", 5).value).toBe(8);
		expect(normalizeFieldbusSize("CHAR", 129).value).toBe(128);
		expect(normalizeFieldbusSize("BOOL", 1).value).toBe(32);
		expect(normalizeFieldbusSize("BOOL", 33).value).toBe(64);
		expect(normalizeFieldbusSize("BOOL", 5000).value).toBe(1024);
		expect(normalizeFieldbusSize("UINT64", 17).value).toBe(16);
		expect(normalizeFieldbusSize("INT8", 0)).toMatchObject({ value: 4 });
		expect(normalizeFieldbusSize("INT32", "abc")).toMatchObject({ value: 1 });
		expect(normalizeFieldbusSize("INT32", "abc").warning).toBeDefined();
		expect(normalizeFieldbusSize("INT32", -5).value).toBe(1);
	});

	it("v308 FB.SIZE: 0 stays, positive rounds up to 4 and clamps at 128, junk is an error", () => {
		expect(normalizeFieldbusSizeV308(0)).toEqual({ value: 0 });
		expect(normalizeFieldbusSizeV308(5)).toMatchObject({ value: 8 });
		expect(normalizeFieldbusSizeV308(129)).toMatchObject({ value: 128 });
		expect(normalizeFieldbusSizeV308("x")).toHaveProperty("error");
		expect(normalizeFieldbusSizeV308(-4)).toHaveProperty("error");
	});
});

describe("checkFieldbusEdits", () => {
	const edit = (key: string, value: string | number, slot = 3) => ({ slot, key, value });

	it("accepts valid v310 edits and reports unchanged", () => {
		const r = checkFieldbusEdits(v310(), [edit("FB.BYTESWAP", "WORD"), edit("FB.DATAFORMAT", "IRITE"), edit("FB.NETWORK.IPADDRESS", "192.168.1.50"), edit("FB.INPUT.NAME", "In")]);
		expect(r.errors).toEqual([]);
		expect(r.edits.map(({ key, value, unchanged }) => [key, value, unchanged])).toEqual([["FB.BYTESWAP", "WORD", false], ["FB.DATAFORMAT", "IRITE", true], ["FB.NETWORK.IPADDRESS", "192.168.1.50", false], ["FB.INPUT.NAME", "In", false]]);
	});

	it("rejects enum, IP, name length and node range violations without producing edits", () => {
		const c = v310();
		const cases: Array<[string, string | number, string]> = [
			["FB.BYTESWAP", "byte", "not one of"], ["FB.DATAFORMAT", "EXTENDED", "not one of"], ["FB.INPUT.TYPE", "FLOAT", "not one of"],
			["FB.NETWORK.IPADDRESS", "300.1.1.1", "IPv4"], ["FB.NETWORK.GATEWAY", "", "IPv4"], ["FB.INPUT.NAME", "", "length 0"],
			["FB.OUTPUT.NAME", "x".repeat(33), "length 33"], ["FB.DEVICENET.NODEADDRESS", 65, "outside 1..64"], ["FB.DEVICENET.NODEADDRESS", 0, "outside 1..64"],
			["FB.PROFIBUS.NODEADDRESS", 127, "outside 1..126"], ["FB.PROFIBUS.NODEADDRESS", "x", "not an integer"],
		];
		for (const [key, value, msg] of cases) {
			const r = checkFieldbusEdits(c, [edit(key, value)]);
			expect(r.errors, `${key}=${value}`).toHaveLength(1);
			expect(r.errors[0]).toContain(msg);
			expect(r.edits).toEqual([]);
		}
		expect(checkFieldbusEdits(c, [edit("FB.DEVICENET.NODEADDRESS", 64), edit("FB.PROFIBUS.NODEADDRESS", 126), edit("FB.INPUT.NAME", "x".repeat(32))]).errors).toEqual([]);
	});

	it("rejects read-only, unknown, absent-line, other-slot and multi-line edits", () => {
		const c = v310();
		expect(checkFieldbusEdits(c, [edit("FB.NETWORKTYPE", "MODBUSTCP")]).errors[0]).toContain("read-only");
		expect(checkFieldbusEdits(c, [edit("FB.FOO", "1")]).errors[0]).toContain("not a v310 fieldbus key");
		expect(checkFieldbusEdits(c, [edit("FB.SIZE", "4")]).errors[0]).toContain("not a v310");
		expect(checkFieldbusEdits(c, [edit("FB.BYTESWAP", "NONE", 4)]).errors[0]).toContain("slot 4");
		expect(checkFieldbusEdits(c, [edit("FB.INPUT.NAME", "a\nb")]).errors[0]).toContain("single line");
		expect(checkFieldbusEdits(c, [edit("FB.BYTESWAP", "NONE"), edit("FB.BYTESWAP", "BYTE")]).errors[0]).toContain("twice");
		const partial = read(revFixture({ assembly: "rev1280.v310.dll", fb: ["FB.BYTESWAP#3=NONE", "FB.INPUT.SIZE#3=4"] }))[0];
		expect(checkFieldbusEdits(partial, [edit("FB.OUTPUT.NAME", "o")]).errors[0]).toContain("no such line");
	});

	it("size edit is normalized by the effective type and warns", () => {
		const r = checkFieldbusEdits(v310({ "FB.INPUT.TYPE": "INT16" }), [edit("FB.INPUT.SIZE", 5)]);
		expect(r.errors).toEqual([]);
		expect(r.edits[0]).toMatchObject({ key: "FB.INPUT.SIZE", input: "5", value: "6" });
		expect(r.warnings.join("\n")).toContain("adjusted to 6");
		// the type edited in the same batch wins over the stored one
		const both = checkFieldbusEdits(v310(), [edit("FB.INPUT.TYPE", "BOOL"), edit("FB.INPUT.SIZE", 40)]);
		expect(both.edits.find(({ key }) => key === "FB.INPUT.SIZE")!.value).toBe("64");
	});

	it("a type change re-applies the size rule to the stored size (derived edit + warning)", () => {
		const r = checkFieldbusEdits(v310(), [edit("FB.OUTPUT.TYPE", "BOOL")]);
		const derived = r.edits.find(({ key }) => key === "FB.OUTPUT.SIZE")!;
		expect(derived).toMatchObject({ value: "32", derived: true, unchanged: false });
		expect(r.warnings.join("\n")).toContain("because FB.OUTPUT.TYPE changed");
		// stored size already valid for the new type: nothing derived
		expect(checkFieldbusEdits(v310(), [edit("FB.OUTPUT.TYPE", "UINT32")]).edits.map(({ key }) => key)).toEqual(["FB.OUTPUT.TYPE"]);
	});

	it("v308 edits: enum EXTENDED, size, nodes", () => {
		const c = v308();
		expect(checkFieldbusEdits(c, [edit("FB.DATAFORMAT", "EXTENDED"), edit("FB.SIZE", 6), edit("FB.DVCNET", 1), edit("FB.PRFBUS", 126)])
			.edits.map(({ key, value }) => [key, value])).toEqual([["FB.DATAFORMAT", "EXTENDED"], ["FB.SIZE", "8"], ["FB.DVCNET", "1"], ["FB.PRFBUS", "126"]]);
		expect(checkFieldbusEdits(c, [edit("FB.DATAFORMAT", "IRITE")]).errors[0]).toContain("not one of");
		expect(checkFieldbusEdits(c, [edit("FB.PRFBUS", 127)]).errors[0]).toContain("outside 1..126");
		expect(checkFieldbusEdits(c, [edit("FB.INPUT.SIZE", 4)]).errors[0]).toContain("not a v308");
	});

	it("context warnings: input/output without IRITE, IP while DHCP is ON", () => {
		const std = checkFieldbusEdits(v310({ "FB.DATAFORMAT": "STANDARD" }), [edit("FB.INPUT.NAME", "x")]);
		expect(std.errors).toEqual([]);
		expect(std.warnings.join("\n")).toContain("only used by Revolution when FB.DATAFORMAT is IRITE");
		const dhcp = checkFieldbusEdits(v310({ "FB.NETWORK.DHCP": "ON" }), [edit("FB.NETWORK.GATEWAY", "1.1.1.1")]);
		expect(dhcp.warnings.join("\n")).toContain("DHCP is ON");
	});
});
