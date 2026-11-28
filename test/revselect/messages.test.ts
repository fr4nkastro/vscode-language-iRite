import { describe, expect, it } from "vitest";
import { docsResultMessage, regenerateConfirm, saveConfirmWarning } from "../../src/revselect/messages";

describe("regenerateConfirm", () => {
	it("names the .rev source and the main.iri target", () => {
		const c = regenerateConfirm("C:\\p\\scale.x.rev", "C:\\p\\main.iri");
		expect(c.message).toBe("Regenerate main.iri from scale.x.rev?");
		expect(c.detail).toContain("scale.x.rev");
		expect(c.detail).toContain("main.iri");
	});
	it("single main.rev keeps the previous text", () => {
		expect(regenerateConfirm("/p/main.rev", "/p/main.iri").message).toBe("Regenerate main.iri from main.rev?");
	});
});

describe("docsResultMessage", () => {
	it("names the .rev used", () => {
		expect(docsResultMessage(3, [], "/p/scale.x.rev")).toBe("iRite: generated 3 documentation file(s) in docs/generated/ from scale.x.rev.");
	});
	it("says when there is no .rev", () => {
		expect(docsResultMessage(2, [], undefined)).toBe("iRite: generated 2 documentation file(s) in docs/generated/ (no .rev file found).");
	});
	it("keeps the skipped list", () => {
		expect(docsResultMessage(1, ["a.md"], "/p/main.rev")).toBe(
			"iRite: generated 1 documentation file(s) in docs/generated/ from main.rev. Skipped 1 hand-written file(s) without the generated marker: a.md.",
		);
	});
});

describe("saveConfirmWarning", () => {
	it("names the file being written", () => {
		expect(saveConfirmWarning("base text.", "/p/scale.x.rev")).toBe("Saving writes to scale.x.rev. base text.");
	});
});
