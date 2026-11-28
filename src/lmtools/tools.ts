/**
 * Pure adapter between the Language Model tools and the headless CLI core (no `vscode` import).
 * Every tool is an entry of `TOOLS`: its input schema (kept identical to `contributes.languageModelTools`
 * in package.json, checked by a test), a `kind` and a `run` that maps the validated input to the phase 1
 * core (`runCli` with an injected `CliIo`, so no parsing or planning logic is duplicated here).
 * The vscode-bound registration (`src/commands/lmTools.ts`) iterates this table; write tools are added
 * as further entries (kind "write").
 */
import * as path from "node:path";
import { fieldType } from "../dbschema/fieldTypes";
import { createDbSchema } from "../dbschema/model";
import { parseRev } from "../rev";
import type { CliIo } from "../cli/revCli";
import { runCli, runCliAsync } from "../cli/revCli";
import type { ModbusReader } from "../cli/fieldbusCommands";
import { peekActive, resolveRev, revUsed } from "./activeRev";
import type { ActiveRevProvider } from "./activeRev";
import { confine, isInside, resolveTarget } from "./paths";
import type { PathDeps, ProjectKind } from "./paths";
import { validateInput } from "./schema";
import type { ObjectSchema } from "./schema";
import type { WritePlan } from "./writeInvocation";
import { WRITE_TOOLS } from "./writeTools";

/** Maximum characters of a tool result text before lists are truncated. */
export const MAX_RESULT_CHARS = 60000;

export interface LiveDiagnostic {
	file: string;
	/** 1-based line. */
	line?: number;
	severity: "error" | "warning" | "info" | "hint";
	message: string;
	/** `Diagnostic.source` as shown in the Problems panel. */
	source?: string;
	code?: string;
}

export interface ToolContext extends PathDeps {
	io: CliIo;
	confirmWrite?(plan: WritePlan): Promise<boolean>;
	cancelled?(): boolean;
	/** Current Problems entries (the vscode layer reads `vscode.languages.getDiagnostics()`). */
	liveDiagnostics?(): LiveDiagnostic[];
	/** Modbus reader for `irite_modbusRead` (tests inject a fake; defaults to the real TCP client). */
	modbusRead?: ModbusReader;
	/** Shared active `.rev` of a project folder (never prompts; the vscode layer wraps `revSelection.peek`). Without it `rev` keeps resolving to the project's main.rev. */
	activeRev?: ActiveRevProvider;
	/** Override of `MAX_RESULT_CHARS` (tests). */
	maxChars?: number;
}

export interface ToolOutput {
	ok: boolean;
	/** Compact JSON text for the model. */
	text: string;
}

export interface ToolDef {
	name: string;
	kind: "read" | "write";
	inputSchema: ObjectSchema;
	run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput>;
}

const REV_PROP = {
	type: "string",
	description:
		"Path of the .rev file or of the iRite project folder (the one with main.rev / main.src), absolute or relative to the first workspace folder. Must be inside an open workspace folder. Optional: when omitted the active .rev of the workspace project is used (the one chosen with iRite: Select active .rev, else main.rev, else the only .rev); if it cannot be decided the tool fails and asks for rev.",
} as const;

const fail = (error: string, extra: Record<string, unknown> = {}): ToolOutput => ({ ok: false, text: JSON.stringify({ ok: false, error, ...extra }) });
const done = (body: unknown): ToolOutput => ({ ok: true, text: JSON.stringify(body) });

/** Shrinks the given lists (all by the same fraction) until the JSON fits; returns the truncation info. */
function fit(body: Record<string, unknown>, lists: unknown[][], max: number, tool: string, hint: string): ToolOutput {
	if (JSON.stringify(body).length <= max) {
		return done(body);
	}
	const originals = lists.map((l) => l.slice());
	const total = originals.reduce((n, l) => n + l.length, 0);
	const render = (k: number): { text: string; shown: number } => {
		let shown = 0;
		lists.forEach((l, i) => {
			const keep = Math.floor(originals[i].length * k);
			l.splice(0, l.length, ...originals[i].slice(0, keep));
			shown += keep;
		});
		const text = JSON.stringify({ ...body, truncated: { shown, total, note: `${tool} result truncated to ${shown} of ${total} entries to stay small. ${hint}` } });
		return { text, shown };
	};
	let lo = 0;
	let hi = 1;
	let best = render(0);
	for (let i = 0; i < 12; i++) {
		const mid = (lo + hi) / 2;
		const r = render(mid);
		if (r.text.length <= max) {
			best = r;
			lo = mid;
		} else {
			hi = mid;
		}
	}
	return { ok: true, text: best.text };
}

function cliJson(argv: string[], io: CliIo): { ok: true; body: Record<string, any> } | { ok: false; out: ToolOutput } {
	return cliResult(runCli(argv, io));
}

function cliResult(r: { code: number; stdout: string; stderr: string }): { ok: true; body: Record<string, any> } | { ok: false; out: ToolOutput } {
	if (r.code !== 0) {
		if (r.stdout.startsWith("{")) {
			try {
				return { ok: false, out: { ok: false, text: JSON.stringify(JSON.parse(r.stdout)) } };
			} catch { /* fall through */ }
		}
		return { ok: false, out: fail(r.stderr.trim() || `rev-cli exited with code ${r.code}`) };
	}
	try {
		return { ok: true, body: JSON.parse(r.stdout) as Record<string, any> };
	} catch {
		return { ok: false, out: fail("rev-cli returned output that is not JSON") };
	}
}

type Target = { ok: true; path: string; file: string; reason: string } | { ok: false; out: ToolOutput };

/** The `.rev` of a call: explicit `rev`, else the active `.rev` (see `resolveRev`). */
async function target(input: Record<string, unknown>, ctx: ToolContext): Promise<Target> {
	const r = await resolveRev(input.rev as string | undefined, ctx);
	return r.ok ? r : { ok: false, out: fail(r.error) };
}

const screensTool: ToolDef = {
	name: "irite_screens",
	kind: "read",
	inputSchema: { type: "object", additionalProperties: false, properties: { rev: REV_PROP } },
	async run(input, ctx) {
		const t = await target(input, ctx);
		if (!t.ok) return t.out;
		const r = cliJson(["screens", t.path], ctx.io);
		return r.ok ? done({ ...r.body, revUsed: revUsed(t) }) : r.out;
	},
};

const widgetsTool: ToolDef = {
	name: "irite_widgets",
	kind: "read",
	inputSchema: {
		type: "object",
		additionalProperties: false,
		properties: {
			rev: REV_PROP,
			screen: { type: "integer", minimum: 0, maximum: 999999, description: "Screen number to list. Optional: defaults to the lowest screen number (use irite_screens to list them)." },
			panel: { type: "string", enum: ["7", "12"], description: 'Panel for the scaled boxes: "7" (800x480, default) or "12" (1280x800).' },
		},
	},
	async run(input, ctx) {
		const t = await target(input, ctx);
		if (!t.ok) return t.out;
		const panel = (input.panel as string | undefined) ?? "7";
		let screen = input.screen as number | undefined;
		let note: string | undefined;
		if (screen === undefined) {
			const s = cliJson(["screens", t.path], ctx.io);
			if (!s.ok) return s.out;
			const numbers: number[] = (s.body.screens ?? []).map((x: { number: number }) => x.number).sort((a: number, b: number) => a - b);
			if (numbers.length > 0) {
				screen = numbers[0];
				if (numbers.length > 1) {
					note = `Showing screen ${screen} of ${numbers.length} screens (${numbers.join(", ")}). Pass "screen" to see another.`;
				}
			}
		}
		const argv = ["widgets", t.path, ...(screen === undefined ? [] : ["--screen", String(screen)]), "--panel", panel];
		const r = cliJson(argv, ctx.io);
		if (!r.ok) return r.out;
		const body: Record<string, any> = { ...r.body, ...(note ? { note } : {}), revUsed: revUsed(t) };
		const lists = (body.screens as Array<{ widgets: unknown[] }>).map((s) => s.widgets);
		return fit(body, lists, ctx.maxChars ?? MAX_RESULT_CHARS, "irite_widgets", 'Use "screen" and "panel" to narrow the request.');
	},
};

const LIVE_SOURCES: Record<string, "irite-sfc" | "irite-db-access"> = { "iRite SFC": "irite-sfc", "iRite DB access": "irite-db-access" };

function liveSection(projectDir: string, ctx: ToolContext) {
	const diagnostics: Array<Record<string, unknown>> = [];
	const bySource = { "irite-sfc": 0, "irite-db-access": 0 };
	const bySeverity = { error: 0, warning: 0, info: 0 };
	for (const d of ctx.liveDiagnostics?.() ?? []) {
		const source = d.source ? LIVE_SOURCES[d.source] : undefined;
		if (!source || !isInside(projectDir, d.file)) continue;
		const severity = d.severity === "hint" ? "info" : d.severity;
		diagnostics.push({ source, severity, file: d.file, line: d.line, message: d.message, code: d.code });
		bySource[source]++;
		bySeverity[severity]++;
	}
	return {
		diagnostics,
		counts: { total: diagnostics.length, bySource, bySeverity },
		note: "Live entries come from the Problems panel (collections irite-sfc and irite-db-access). irite-sfc entries exist only while the SFC diagram is open; they can repeat items from the static 'diagnostics' list.",
	};
}

const diagnoseTool: ToolDef = {
	name: "irite_diagnose",
	kind: "read",
	inputSchema: { type: "object", additionalProperties: false, properties: { rev: REV_PROP } },
	async run(input, ctx) {
		const pt = await resolveTarget(input.rev as string | undefined, "project", ctx);
		if (!pt.ok) return fail(pt.error);
		const t = pt;
		const r = cliJson(["diagnose", t.path], ctx.io);
		if (!r.ok) return r.out;
		const lower = t.path.toLowerCase();
		const projectDir = lower.endsWith(".rev") || lower.endsWith(".src") ? path.dirname(t.path) : t.path;
		const live = liveSection(projectDir, ctx);
		const body: Record<string, any> = { ...r.body, live };
		return fit(body, [body.diagnostics as unknown[], live.diagnostics], ctx.maxChars ?? MAX_RESULT_CHARS, "irite_diagnose", "Counts are complete; ask about one project or file to see the rest.");
	},
};

const dbSchemaTool: ToolDef = {
	name: "irite_dbSchema",
	kind: "read",
	inputSchema: { type: "object", additionalProperties: false, properties: { rev: REV_PROP } },
	async run(input, ctx) {
		const t = await target(input, ctx);
		if (!t.ok) return t.out;
		const text = ctx.io.readText(t.path);
		if (text === undefined) return fail(`Cannot read ${t.path}`);
		try {
			const schema = createDbSchema(parseRev(text));
			return done({
				ok: true,
				file: path.basename(t.path),
				revUsed: revUsed(t),
				tables: schema.tables.map((tb) => ({
					index: tb.index,
					name: tb.name,
					maxRecords: tb.maxRecords,
					fields: tb.fields.map((f) => ({ name: f.name, typeCode: f.typeCode, type: fieldType(f.typeCode)?.name ?? `Unknown (${f.typeCode})`, size: f.size })),
				})),
			});
		} catch (e) {
			return fail(`Cannot read the database schema: ${e instanceof Error ? e.message : String(e)}`);
		}
	},
};

const PROJECT_PROP = {
	type: "string",
	description:
		"Path of the iRite project folder (the one with main.src) or of its main.src / main.rev, absolute or relative to the first workspace folder. Must be inside an open workspace folder. Optional: when omitted the project of the workspace is used; if there are several, pass it.",
} as const;
const SWAP_PROP = { type: "string", enum: ["None", "Byte", "Word", "Both"], description: 'Card "Data Swap": None, Byte, Word or Both.' } as const;
const CARD_TYPE = ["int16", "int32", "real32"];
const SLOT_PROP = { type: "integer", minimum: 1, maximum: 6, description: "Option-card slot 1..6 whose fieldbus card config is used. Optional: defaults to the lowest slot that has a card." } as const;
const CARD_REV_PROP = {
	type: "string",
	description: "Path of the .rev (or of the project folder with main.rev), inside the workspace, whose fieldbus card configuration (FB.* keys) feeds the map: swap and input/output types. The explicit swap/outputType/... inputs win over it. Optional: defaults to the active .rev (iRite: Select active .rev, else main.rev, else the only .rev) when it holds a fieldbus card; otherwise the map runs without card configuration and says so.",
} as const;

/** Project folder for the CLI (it takes a folder or main.src, never main.rev). */
async function projectDir(rev: unknown, ctx: ToolContext): Promise<{ ok: true; path: string } | { ok: false; out: ToolOutput }> {
	const t = await resolveTarget(rev as string | undefined, "project", ctx);
	if (!t.ok) return { ok: false, out: fail(t.error) };
	return { ok: true, path: t.path.toLowerCase().endsWith(".rev") ? path.dirname(t.path) : t.path };
}

interface CardSource {
	/** Path passed to the CLI as `--rev` (none: no card configuration). */
	path?: string;
	file?: string;
	reason?: string;
	slot?: number;
	/** Why the active `.rev` supplied no card (told to the model, never silent). */
	note?: string;
}

/** Card source of a map: explicit `cardRev`, else the active `.rev` when it holds a fieldbus card (slot = the requested or lowest). */
async function cardSource(explicit: unknown, projectPath: string, slot: unknown, ctx: ToolContext): Promise<{ ok: true; src: CardSource } | { ok: false; out: ToolOutput }> {
	const slotArgs = slot === undefined ? [] : ["--slot", String(slot)];
	let found: { path: string; file: string; reason: string } | undefined;
	let note: string | undefined;
	if (explicit !== undefined) {
		const t = await target({ rev: explicit }, ctx);
		if (!t.ok) return t;
		found = t;
	} else if (ctx.activeRev) {
		const a = await peekActive(projectPath, ctx);
		if (a.path) {
			found = { path: a.path, file: a.file as string, reason: a.reason };
		} else {
			note = `No active .rev (${a.error ?? a.reason}); the map ran without card configuration. Pass cardRev or run "iRite: Select active .rev".`;
		}
	}
	if (!found) return { ok: true, src: note ? { note } : {} };
	const card = cliJson(["fieldbus", "card", found.path, ...slotArgs], ctx.io);
	const cards = card.ok ? (card.body.cards as Array<{ slot: number }>) : [];
	if (explicit === undefined && cards.length === 0) {
		return { ok: true, src: { note: `Active .rev ${found.file} has no fieldbus card${slot === undefined ? "" : ` in slot ${slot}`}; the map ran without card configuration. Pass cardRev to use another .rev.` } };
	}
	return { ok: true, src: { path: found.path, file: found.file, reason: found.reason, slot: cards[0]?.slot } };
}

const fieldbusMapTool: ToolDef = {
	name: "irite_fieldbusMap",
	kind: "read",
	inputSchema: {
		type: "object",
		additionalProperties: false,
		properties: {
			rev: PROJECT_PROP,
			cardRev: CARD_REV_PROP,
			slot: SLOT_PROP,
			swap: SWAP_PROP,
			registerBase: { type: "integer", minimum: 300001, maximum: 465536, description: "Modicon address of slot 1 of the 1280 -> master image (default 400257 when the code has no 4xxxxx comment)." },
			outputType: { type: "string", enum: CARD_TYPE, description: "Card output (1280 -> master) element type." },
			outputSize: { type: "integer", minimum: 0, maximum: 65535, description: "Card output size in registers (unit unconfirmed); only used for bounds warnings." },
			inputType: { type: "string", enum: CARD_TYPE, description: "Card input (master -> 1280) element type." },
			inputSize: { type: "integer", minimum: 0, maximum: 65535, description: "Card input size in registers (unit unconfirmed); only used for bounds warnings." },
		},
	},
	async run(input, ctx) {
		const t = await projectDir(input.rev, ctx);
		if (!t.ok) return t.out;
		const argv = ["fieldbus", "map", t.path];
		const opt = (flag: string, v: unknown) => v === undefined || argv.push(flag, String(v));
		const card = await cardSource(input.cardRev, t.path, input.slot, ctx);
		if (!card.ok) return card.out;
		if (card.src.path) argv.push("--rev", card.src.path);
		opt("--slot", input.slot);
		opt("--swap", input.swap);
		opt("--register-base", input.registerBase);
		opt("--output-type", input.outputType);
		opt("--output-size", input.outputSize);
		opt("--input-type", input.inputType);
		opt("--input-size", input.inputSize);
		const r = cliJson(argv, ctx.io);
		if (!r.ok) return r.out;
		const body: Record<string, any> = { ...r.body };
		if (card.src.path) body.revUsed = revUsed({ file: card.src.file as string, reason: card.src.reason as string }, { slot: (r.body.cardSource?.slot as number | undefined) ?? card.src.slot });
		if (card.src.note) body.messages = [...((body.messages as unknown[]) ?? []), { severity: "info", code: "card-source-none", text: card.src.note }];
		const lists = (body.ports as Array<{ entries: unknown[] }>).map((p) => p.entries);
		return fit(body, lists, ctx.maxChars ?? MAX_RESULT_CHARS, "irite_fieldbusMap", "Ask for the map of a smaller project.");
	},
};

const fieldbusCardTool: ToolDef = {
	name: "irite_fieldbusCard",
	kind: "read",
	inputSchema: { type: "object", additionalProperties: false, properties: { rev: REV_PROP, slot: { ...SLOT_PROP, description: "Option-card slot 1..6. Optional: defaults to every slot that has a fieldbus card." } } },
	async run(input, ctx) {
		const t = await target(input, ctx);
		if (!t.ok) return t.out;
		const r = cliJson(["fieldbus", "card", t.path, ...(input.slot === undefined ? [] : ["--slot", String(input.slot)])], ctx.io);
		const slots = r.ok ? (r.body.cards as Array<{ slot: number }>).map((c) => c.slot) : [];
		return r.ok ? done({ ...r.body, revUsed: revUsed(t, { slots }) }) : r.out;
	},
};

const modbusReadTool: ToolDef = {
	name: "irite_modbusRead",
	kind: "read",
	inputSchema: {
		type: "object",
		additionalProperties: false,
		required: ["host"],
		properties: {
			host: { type: "string", minLength: 1, maxLength: 253, description: "IP address or host name of the 1280 (Modbus TCP server)." },
			port: { type: "integer", minimum: 1, maximum: 65535, description: "TCP port (default 502)." },
			unit: { type: "integer", minimum: 0, maximum: 255, description: "Modbus unit id (default 1)." },
			fn: { type: "string", enum: ["3", "4"], description: "Read function: 3 holding registers (default) or 4 input registers. Implied by a Modicon address." },
			address: { type: "integer", minimum: 0, maximum: 465536, description: "First register: a 0-based protocol address (0..65535) or a Modicon 3xxxxx/4xxxxx register such as 400257 (sets fn). Required unless map is given." },
			count: { type: "integer", minimum: 1, maximum: 125, description: "Number of 16-bit registers (1..125). Required unless map is given." },
			timeoutMs: { type: "integer", minimum: 1, maximum: 600000, description: "Timeout in milliseconds (default 2000)." },
			type: { type: "string", enum: ["int16", "uint16", "int32", "uint32", "real32"], description: "How to decode the registers (default uint16)." },
			swap: SWAP_PROP,
			map: { type: "string", description: "Project folder or main.src (inside the workspace): reads the range of the inferred toMaster entries and decodes each by name; replaces address, count and type." },
			rev: { type: "string", description: "Only with map: path of the .rev (or project folder) inside the workspace whose fieldbus card config supplies the swap used for the map and the decoding (an explicit swap wins). Optional: defaults to the active .rev (iRite: Select active .rev, else main.rev, else the only .rev) when it holds a card." },
			slot: SLOT_PROP,
		},
	},
	async run(input, ctx) {
		const argv = ["modbus", "read", "--host", String(input.host)];
		const opt = (flag: string, v: unknown) => v === undefined || argv.push(flag, String(v));
		opt("--port", input.port);
		opt("--unit", input.unit);
		opt("--fn", input.fn);
		opt("--address", input.address);
		opt("--count", input.count);
		opt("--timeout-ms", input.timeoutMs);
		opt("--type", input.type);
		opt("--swap", input.swap);
		let used: CardSource | undefined;
		if (input.map !== undefined) {
			const t = await projectDir(input.map, ctx);
			if (!t.ok) return t.out;
			argv.push("--map", t.path);
			const card = await cardSource(input.rev, t.path, input.slot, ctx);
			if (!card.ok) return card.out;
			if (card.src.path) argv.push("--rev", card.src.path);
			opt("--slot", input.slot);
			used = card.src;
		} else if (input.rev !== undefined || input.slot !== undefined) {
			return fail("rev and slot only apply together with map");
		}
		const r = cliResult(await runCliAsync(argv, ctx.io, { modbusRead: ctx.modbusRead }));
		if (!r.ok) return r.out;
		const body: Record<string, any> = { ...r.body };
		if (used?.path) body.revUsed = revUsed({ file: used.file as string, reason: used.reason as string }, { slot: used.slot });
		if (used?.note) body.cardSourceNote = used.note;
		return done(body);
	},
};

const probeTypes = ["INT16", "UINT16", "INT32", "UINT32", "UINT64", "INT8", "UINT8", "CHAR", "BOOL"];

const modbusProbeSizeTool: ToolDef = {
	name: "irite_modbusProbeSize",
	kind: "read",
	inputSchema: {
		type: "object",
		additionalProperties: false,
		required: ["host", "base"],
		properties: {
			host: { type: "string", minLength: 1, maxLength: 253, description: "IP address or host name of the 1280 (Modbus TCP server)." },
			port: { type: "integer", minimum: 1, maximum: 65535, description: "TCP port (default 502)." },
			unit: { type: "integer", minimum: 0, maximum: 255, description: "Modbus unit id (default 1)." },
			fn: { type: "string", enum: ["3", "4"], description: "Read function: 3 holding registers (default) or 4 input registers. Implied by a Modicon address." },
			base: { type: "integer", minimum: 0, maximum: 465536, description: "First register of the image being probed: a 0-based protocol address (0..65535) or a Modicon 3xxxxx/4xxxxx register such as 400257 (sets fn). Required: it cannot be derived from the .rev." },
			type: { type: "string", enum: probeTypes, description: "Element type of the card side (e.g. INT32). Optional with rev + slot + side (taken from FB.INPUT.TYPE / FB.OUTPUT.TYPE)." },
			size: { type: "integer", minimum: 1, maximum: 65535, description: "FB.*.SIZE value to test. Optional with rev + slot + side (taken from the .rev)." },
			rev: { type: "string", description: "Path of the .rev (or project folder) inside the workspace whose card supplies type and size. Optional: defaults to the active .rev (iRite: Select active .rev, else main.rev, else the only .rev). Needs slot and side." },
			slot: { type: "integer", minimum: 1, maximum: 6, description: "Option-card slot 1..6 of the card (with side)." },
			side: { type: "string", enum: ["input", "output"], description: "Card side: input (master -> 1280) or output (1280 -> master)." },
			timeoutMs: { type: "integer", minimum: 1, maximum: 600000, description: "Timeout in milliseconds (default 2000)." },
		},
	},
	async run(input, ctx) {
		const argv = ["modbus", "probe-size", "--host", String(input.host)];
		const opt = (flag: string, v: unknown) => v === undefined || argv.push(flag, String(v));
		opt("--port", input.port);
		opt("--unit", input.unit);
		opt("--fn", input.fn);
		opt("--base", input.base);
		opt("--type", input.type);
		opt("--size", input.size);
		opt("--timeout-ms", input.timeoutMs);
		let t: (Target & { ok: true }) | undefined;
		if (input.rev !== undefined || input.slot !== undefined || input.side !== undefined || input.type === undefined || input.size === undefined) {
			const r = await target(input, ctx);
			if (!r.ok) return r.out;
			t = r;
			argv.push("--rev", r.path);
			opt("--slot", input.slot);
			opt("--side", input.side);
		}
		const r = cliResult(await runCliAsync(argv, ctx.io, { modbusRead: ctx.modbusRead }));
		if (!r.ok) return r.out;
		return done(t ? { ...r.body, revUsed: revUsed(t, { slot: input.slot as number | undefined }) } : r.body);
	},
};

/** Registration table: the vscode layer registers one tool per entry. T2 adds the write tools here. */
export const TOOLS: readonly ToolDef[] = [screensTool, widgetsTool, diagnoseTool, dbSchemaTool, fieldbusMapTool, fieldbusCardTool, modbusReadTool, modbusProbeSizeTool, ...WRITE_TOOLS];

/** Validates the input against the tool schema and runs it. Never throws. */
export async function runTool(name: string, input: unknown, ctx: ToolContext): Promise<ToolOutput> {
	const def = TOOLS.find((t) => t.name === name);
	if (!def) return fail(`Unknown tool ${name}`);
	const v = validateInput(def.inputSchema, input);
	if (!v.ok) return fail(v.errors.join("; "));
	let blocked: string | undefined;
	const allowed = (p: string) => {
		const result = confine(p, ctx);
		if (!result.ok) blocked ??= result.error;
		return result.ok;
	};
	const io: CliIo = {
		exists: p => allowed(p) && ctx.io.exists(p),
		readText: p => allowed(p) ? ctx.io.readText(p) : undefined,
		readBinary: p => allowed(p) ? ctx.io.readBinary(p) : undefined,
	};
	try {
		const result = await def.run(v.value, def.kind === "write" ? ctx : { ...ctx, io });
		return blocked ? fail(blocked) : result;
	} catch (e) {
		return fail(blocked ?? `Tool ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
	}
}
