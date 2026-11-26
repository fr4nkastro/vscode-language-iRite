import { rewriteConfigHash } from "../../src/rev/configHash";
import { FIELDBUS_V310_KEYS } from "../../src/rev/fieldbus";

export const V308_LINES = ["FB.BYTESWAP#3=NONE", "FB.DATAFORMAT#3=STANDARD", "FB.SIZE#3=0", "FB.DVCNET#3=63", "FB.PRFBUS#3=126"];

/** The 42 v310 lines of a slot in model order, with sample-like values (an IRITE card; one read-only value is a single space). */
export function v310Lines(slot: number, over: Record<string, string> = {}): string[] {
	const sample: Record<string, string> = {
		"FB.DATAFORMAT": "IRITE", "FB.BYTESWAP": "BYTE", "FB.INPUT.SIZE": "12", "FB.OUTPUT.SIZE": "12",
		"FB.INPUT.TYPE": "INT32", "FB.OUTPUT.TYPE": "INT32", "FB.NETWORKTYPE": "ETHERNETIP", "FB.MODULETYPE": "M30",
		"FB.PRODUCTNAME": "Card & <x>", "FB.PROFIBUS.SERIALNUMBER": " ", ...over,
	};
	return FIELDBUS_V310_KEYS.map((spec) => {
		const raw = sample[spec.key] ?? spec.default;
		return `${spec.key}#${slot}=${raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}`;
	});
}

export interface FixtureOpts { assembly?: string; crlf?: boolean; before?: string[]; fb: string[]; hardware?: string; after?: string[] }

/** A byte-per-char `.rev` (BOM, header, Config) with a valid ConfigHash. */
export function revFixture(o: FixtureOpts): string {
	const eol = o.crlf === false ? "\n" : "\r\n";
	const cfg = [...(o.before ?? ["SC.ALIAS#1=SCALE_1"]), `HARDWARE=${o.hardware ?? "3,5,8,0,0,0"}`, ...o.fb, ...(o.after ?? ["STRM.STREAM#1=1", "WDGT#1=4,0,0,10,10,Hi"])].join(eol) + eol;
	const text = [
		"\u00EF\u00BB\u00BF<?xml version=\"1.0\" encoding=\"utf-8\" standalone=\"yes\"?>", "<Indicator>",
		`  <Revision value="1.0.0.1" />`, `  <IndicatorModel value="1280" />`, `  <ChildAssembly value="${o.assembly ?? "rev1280.v308.dll"}" />`,
		`  <ConfigHash value="0 " />`, `  <Config>${cfg}</Config>`, `  <CustomData><CustomHash value="1 " /><Printers>P</Printers></CustomData>`, "</Indicator>", "",
	].join("\r\n");
	return rewriteConfigHash(text);
}
