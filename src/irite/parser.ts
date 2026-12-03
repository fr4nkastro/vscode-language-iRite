import type { IriteCall, IriteConstant, IriteField, IriteFileModel, IriteForLoop, IriteIndexAccess, IriteInclude, IriteRoutine } from './model';
import { joinTokens, tokenize, type Token } from './tokenizer';

/** Words that are never call targets / bare routine references. */
const NON_CALL_WORDS = new Set([
	'begin', 'end', 'if', 'then', 'elsif', 'else', 'loop', 'while', 'for', 'to', 'by', 'exit', 'return', 'var',
	'constant', 'type', 'is', 'record', 'database', 'array', 'of', 'procedure', 'function', 'handler', 'program',
	'not', 'and', 'or', 'xor', 'mod', 'div', 'do', 'case', 'external',
]);
const ROUTINE_WORDS = new Set(['procedure', 'function', 'handler']);

type Frame =
	| { kind: 'if'; seen: string[]; cur: string }
	| { kind: 'loop'; forLoop?: IriteForLoop }
	| { kind: 'block' };

class Parser {
	private i = 0;
	readonly model: IriteFileModel;
	private tokens: Token[] = [];
	private programName = 'main';

	constructor(private readonly text: string, private readonly file: string) {
		this.model = {
			file, includes: [], databases: [], enums: [], records: [], constants: [], routines: [], diagnostics: [],
		};
	}

	run(): IriteFileModel {
		const tk = tokenize(this.text);
		this.tokens = tk.tokens;
		for (const e of tk.errors) {
			this.diag(e.line, e.message);
		}
		this.model.includes = scanIncludes(this.text);
		while (this.i < this.tokens.length) {
			const before = this.i;
			this.topLevel();
			if (this.i === before) {
				this.i++;
			}
		}
		return this.model;
	}

	private diag(line: number, message: string): void {
		this.model.diagnostics.push({ file: this.file, line, message });
	}

	private get tok(): Token | undefined {
		return this.tokens[this.i];
	}

	private peek(offset = 0): Token | undefined {
		return this.tokens[this.i + offset];
	}

	private is(lower: string, offset = 0): boolean {
		const t = this.peek(offset);
		return t !== undefined && t.kind !== 'str' && t.lower === lower;
	}

	/** Index of the next token (from `from`) with this lowercase text at bracket depth 0, or -1. */
	private find(lower: string, from: number, stopAtSemicolon = false): number {
		let depth = 0;
		for (let k = from; k < this.tokens.length; k++) {
			const t = this.tokens[k];
			if (t.kind === 'str') {
				continue;
			}
			if (depth <= 0 && t.lower === lower) {
				return k;
			}
			if (t.text === '(' || t.text === '[') {
				depth++;
			} else if (t.text === ')' || t.text === ']') {
				depth--;
			} else if (stopAtSemicolon && t.text === ';') {
				return -1;
			}
		}
		return -1;
	}

	private skipStatement(): void {
		while (this.i < this.tokens.length) {
			const t = this.tokens[this.i++];
			if (t.kind === 'str') {
				continue;
			}
			if (t.lower === 'record' || t.lower === 'database') {
				while (this.i < this.tokens.length && !(this.is('end') && this.is(t.lower, 1))) {
					this.i++;
				}
				this.i += 2;
			} else if (t.text === ';') {
				return;
			}
		}
	}

	private topLevel(): void {
		const t = this.tok!;
		if (t.kind === 'id' && t.lower === 'type') {
			this.typeDecl();
		} else if (t.kind === 'id' && ROUTINE_WORDS.has(t.lower)) {
			this.routine();
		} else if (t.kind === 'id' && t.lower === 'program') {
			if (this.peek(1)?.kind === 'id') {
				this.programName = this.peek(1)!.text;
			}
			this.skipStatement();
		} else if (t.kind === 'id' && t.lower === 'begin') {
			// Program body (main.src): modelled as a procedure named after the program.
			const routine: IriteRoutine = {
				file: this.file, line: t.line, kind: 'procedure', name: this.programName,
				params: [], startLine: t.line, endLine: t.line, calls: [],
			};
			this.model.routines.push(routine);
			this.i++;
			this.body(routine);
		} else if (t.kind === 'id' && t.lower === 'var') {
			this.i++;
		} else if (t.kind === 'id' && !NON_CALL_WORDS.has(t.lower) && this.peek(1)?.text === ':') {
			this.varOrConstant();
		} else {
			this.diag(t.line, `Unrecognized top-level construct near "${t.text}"`);
			this.skipStatement();
		}
	}

	private fieldList(endWord: string): IriteField[] {
		const fields: IriteField[] = [];
		while (this.i < this.tokens.length && !(this.is('end') && this.is(endWord, 1))) {
			const semi = this.find(';', this.i);
			const end = semi === -1 ? this.tokens.length : semi;
			const stop = this.findEndWord(this.i, end, endWord);
			const sliceEnd = stop === -1 ? end : stop;
			const colon = this.find(':', this.i);
			if (colon !== -1 && colon < sliceEnd) {
				const type = joinTokens(this.tokens.slice(colon + 1, sliceEnd));
				for (const n of this.tokens.slice(this.i, colon).filter(x => x.kind === 'id')) {
					fields.push({ name: n.text, type });
				}
			} else if (sliceEnd > this.i) {
				this.diag(this.tokens[this.i].line, 'Unparseable field declaration');
			}
			this.i = stop !== -1 ? stop : end + 1;
		}
		this.i += 2;
		if (this.tok?.text === ';') {
			this.i++;
		}
		return fields;
	}

	private findEndWord(from: number, to: number, word: string): number {
		for (let k = from; k < to; k++) {
			if (this.tokens[k].lower === 'end' && this.tokens[k + 1]?.lower === word) {
				return k;
			}
		}
		return -1;
	}

	private typeDecl(): void {
		const start = this.tok!;
		const name = this.peek(1);
		if (!name || name.kind !== 'id' || !this.is('is', 2)) {
			this.diag(start.line, 'Malformed type declaration');
			this.skipStatement();
			return;
		}
		const kind = this.peek(3);
		this.i += 3;
		if (kind?.lower === 'database') {
			this.i++;
			let alias = '';
			if (this.tok?.text === '(') {
				const s = this.peek(1);
				alias = s?.kind === 'str' ? s.text.slice(1, -1) : '';
				const close = this.find(')', this.i + 1);
				this.i = close === -1 ? this.i + 1 : close + 1;
			}
			const fields = this.fieldList('database');
			this.model.databases.push({ file: this.file, line: start.line, typeName: name.text, alias, fields });
		} else if (kind?.lower === 'record') {
			this.i++;
			const fields = this.fieldList('record');
			this.model.records.push({ file: this.file, line: start.line, name: name.text, fields });
		} else if (kind?.text === '(') {
			this.i++;
			const members: string[] = [];
			let expectMember = true;
			let closed = false;
			while (this.i < this.tokens.length) {
				const t = this.tokens[this.i++];
				if (t.text === ')') {
					closed = true;
					break;
				}
				if (t.text === ',') {
					expectMember = true;
				} else if (expectMember && t.kind === 'id') {
					members.push(t.text);
					expectMember = false;
				} else if (t.text === ';') {
					break;
				}
			}
			if (!closed) {
				this.diag(start.line, `Unterminated enum "${name.text}"`);
			}
			if (this.tok?.text === ';') {
				this.i++;
			}
			this.model.enums.push({ file: this.file, line: start.line, name: name.text, members });
		} else if (kind?.lower === 'array') {
			this.noteArrayType(name, this.i);
			this.skipStatement();
		} else {
			this.diag(start.line, `Unsupported type declaration "${name.text}"`);
			this.skipStatement();
		}
	}

	/** Records `array[bounds] of Elem` where tokens[at] is the `array` word (best effort, silent when malformed). */
	private noteArrayType(name: Token, at: number): void {
		if (this.tokens[at + 1]?.text !== '[') {
			return;
		}
		const close = this.find(']', at + 2, true);
		if (close === -1) {
			return;
		}
		const semi = this.find(';', close, true);
		const end = semi === -1 ? this.tokens.length : semi;
		const elem = this.tokens[close + 1]?.lower === 'of' ? joinTokens(this.tokens.slice(close + 2, end)) : '';
		(this.model.arrayTypes ??= []).push({
			file: this.file, line: name.line, name: name.text,
			bounds: joinTokens(this.tokens.slice(at + 2, close)), elementType: elem,
		});
	}

	private varOrConstant(): void {
		const name = this.tok!;
		const semi = this.find(';', this.i);
		const end = semi === -1 ? this.tokens.length : semi;
		if (this.is('constant', 2)) {
			const assign = this.find(':=', this.i, true);
			if (assign !== -1 && assign < end) {
				const constant: IriteConstant = {
					file: this.file,
					line: name.line,
					name: name.text,
					type: joinTokens(this.tokens.slice(this.i + 3, assign)),
					value: joinTokens(this.tokens.slice(assign + 1, end)),
				};
				const comment = semi === -1 ? undefined : this.trailingComment(this.tokens[semi].end);
				if (comment) {
					constant.comment = comment;
				}
				this.model.constants.push(constant);
			} else {
				this.diag(name.line, `Malformed constant "${name.text}"`);
			}
			this.i = end + 1;
		} else {
			this.skipStatement(); // global variable
		}
	}

	/** Text of a `-- comment` that follows `from` on the same line, trimmed; undefined when none. */
	private trailingComment(from: number): string | undefined {
		let nl = this.text.indexOf(String.fromCharCode(10), from);
		if (nl === -1) {
			nl = this.text.length;
		}
		const m = /^--(.*)$/.exec(this.text.slice(from, nl).trim());
		const c = m?.[1].trim();
		return c ? c : undefined;
	}

	private parseParams(open: number, close: number): IriteField[] {
		const params: IriteField[] = [];
		let groupStart = open + 1;
		for (let k = open + 1; k <= close; k++) {
			if (k === close || this.tokens[k].text === ';') {
				const group = this.tokens.slice(groupStart, k);
				const colon = group.findIndex(t => t.text === ':');
				if (colon !== -1) {
					const type = joinTokens(group.slice(colon + 1));
					for (const n of group.slice(0, colon)) {
						if (n.kind === 'id' && n.lower !== 'var' && n.lower !== 'const') {
							params.push({ name: n.text, type });
						}
					}
				} else if (group.length) {
					this.diag(group[0].line, 'Unparseable parameter');
				}
				groupStart = k + 1;
			}
		}
		return params;
	}

	private routine(): void {
		const kw = this.tok!;
		const nameTok = this.peek(1);
		if (!nameTok || nameTok.kind !== 'id' || NON_CALL_WORDS.has(nameTok.lower)) {
			this.diag(kw.line, `Malformed ${kw.lower} declaration`);
			this.i++;
			return;
		}
		this.i += 2;
		let params: IriteField[] = [];
		if (this.tok?.text === '(') {
			const close = this.find(')', this.i + 1);
			if (close === -1) {
				this.diag(kw.line, `Unterminated parameter list for "${nameTok.text}"`);
				this.skipStatement();
				return;
			}
			params = this.parseParams(this.i, close);
			this.i = close + 1;
		}
		let returnType: string | undefined;
		if (this.tok?.text === ':') {
			const semi = this.find(';', this.i);
			const end = semi === -1 ? this.tokens.length : semi;
			returnType = joinTokens(this.tokens.slice(this.i + 1, end));
			this.i = end;
		}
		if (this.tok?.text === ';') {
			this.i++;
		}
		const routine: IriteRoutine = {
			file: this.file,
			line: kw.line,
			kind: kw.lower as IriteRoutine['kind'],
			name: nameTok.text,
			params,
			startLine: kw.line,
			endLine: kw.line,
			calls: [],
		};
		if (returnType !== undefined) {
			routine.returnType = returnType;
		}
		this.model.routines.push(routine);
		// Locals until `begin`; another declaration first means this one has no body.
		while (this.i < this.tokens.length && !this.is('begin')) {
			const t = this.tokens[this.i];
			if (t.kind === 'id' && (ROUTINE_WORDS.has(t.lower) || t.lower === 'type' || t.lower === 'program')) {
				routine.forward = true;
				routine.endLine = this.tokens[this.i - 1]?.line ?? kw.line;
				return;
			}
			this.i++;
		}
		if (this.i >= this.tokens.length) {
			routine.forward = true;
			return;
		}
		this.i++; // begin
		this.body(routine);
	}

	private body(routine: IriteRoutine): void {
		const frames: Frame[] = [];
		const conds = (upTo = frames.length): string[] =>
			frames.slice(0, upTo).flatMap(f => (f.kind === 'if' ? [f.cur] : []));
		let lastLine = routine.startLine;
		while (this.i < this.tokens.length) {
			const t = this.tokens[this.i];
			lastLine = t.line;
			if (t.kind === 'id' && ROUTINE_WORDS.has(t.lower)) {
				this.diag(t.line, `Missing "end" for ${routine.kind} "${routine.name}"`);
				routine.endLine = this.tokens[this.i - 1].line;
				return;
			}
			if (t.kind === 'id') {
				if (t.lower === 'if' || t.lower === 'elsif' || t.lower === 'while' || t.lower === 'for') {
					this.conditional(routine, frames, conds);
					continue;
				}
				if (t.lower === 'else') {
					const top = frames[frames.length - 1];
					if (top?.kind === 'if') {
						top.seen.push(top.cur);
						top.cur = `not (${top.seen.join(' or ')})`;
					} else {
						this.diag(t.line, '"else" without matching "if"');
					}
					this.i++;
					continue;
				}
				if (t.lower === 'loop' || t.lower === 'begin') {
					frames.push({ kind: t.lower === 'loop' ? 'loop' : 'block' });
					this.i++;
					continue;
				}
				if (t.lower === 'end') {
					const next = this.peek(1);
					this.i++;
					if (next?.lower === 'if' || next?.lower === 'loop') {
						this.i++;
						closeFrame(frames.pop(), t.line);
					} else if (frames.length > 0) {
						closeFrame(frames.pop(), t.line);
					} else {
						routine.endLine = t.line;
						if (this.tok?.kind === 'id' && !NON_CALL_WORDS.has(this.tok.lower) && this.peek(1)?.text === ';') {
							this.i++; // `end Name;`
						}
						if (this.tok?.text === ';') {
							this.i++;
						}
						return;
					}
					continue;
				}
			}
			this.scanCalls(routine, this.i, this.i + 1, conds());
			this.i++;
		}
		this.diag(lastLine, `Missing "end" for ${routine.kind} "${routine.name}"`);
		routine.endLine = lastLine;
	}

	/** Handles `if`, `elsif`, `while`, `for` heads: scans the condition for calls and updates frames. */
	private conditional(routine: IriteRoutine, frames: Frame[], conds: (upTo?: number) => string[]): void {
		const t = this.tokens[this.i];
		const closer = t.lower === 'if' || t.lower === 'elsif' ? 'then' : 'loop';
		const stop = this.find(closer, this.i + 1, true);
		const condEnd = stop === -1 ? this.i + 1 : stop;
		const condText = joinTokens(this.tokens.slice(this.i + 1, condEnd));
		const top = frames[frames.length - 1];
		const outer = t.lower === 'elsif' ? Math.max(frames.length - 1, 0) : frames.length;
		this.scanCalls(routine, this.i + 1, condEnd, conds(outer));
		if (stop === -1) {
			this.diag(t.line, `Missing "${closer}" after "${t.lower}"`);
		}
		if (t.lower === 'if') {
			frames.push({ kind: 'if', seen: [], cur: condText });
		} else if (t.lower === 'elsif') {
			if (top?.kind === 'if') {
				top.seen.push(top.cur);
				top.cur = condText;
			} else {
				this.diag(t.line, '"elsif" without matching "if"');
			}
		} else {
			const forLoop = t.lower === 'for' ? this.noteForLoop(routine, this.i + 1, condEnd, t.line) : undefined;
			frames.push(forLoop ? { kind: 'loop', forLoop } : { kind: 'loop' });
		}
		this.i = stop === -1 ? condEnd : stop + 1;
	}

	/** Records `v := a to b [by c]` for the head tokens in [from, to); undefined when it does not have that shape. */
	private noteForLoop(routine: IriteRoutine, from: number, to: number, line: number): IriteForLoop | undefined {
		const v = this.tokens[from];
		if (v?.kind !== 'id' || this.tokens[from + 1]?.text !== ':=') {
			return undefined;
		}
		let depth = 0;
		let toAt = -1;
		let byAt = -1;
		for (let k = from + 2; k < to; k++) {
			const t = this.tokens[k];
			if (t.kind === 'str') {
				continue;
			}
			if (t.text === '(' || t.text === '[') {
				depth++;
			} else if (t.text === ')' || t.text === ']') {
				depth--;
			} else if (depth === 0 && t.lower === 'to' && toAt === -1) {
				toAt = k;
			} else if (depth === 0 && t.lower === 'by' && toAt !== -1 && byAt === -1) {
				byAt = k;
			}
		}
		if (toAt === -1) {
			return undefined;
		}
		const loop: IriteForLoop = {
			var: v.text,
			from: joinTokens(this.tokens.slice(from + 2, toAt)),
			to: joinTokens(this.tokens.slice(toAt + 1, byAt === -1 ? to : byAt)),
			line,
		};
		if (byAt !== -1) {
			loop.by = joinTokens(this.tokens.slice(byAt + 1, to));
		}
		(routine.forLoops ??= []).push(loop);
		return loop;
	}

	/** Records `name := expr;` at token index k when it starts a statement (not the `for` head). */
	private noteLocalAssign(routine: IriteRoutine, k: number): void {
		const prev = this.tokens[k - 1];
		if (this.tokens[k + 1]?.text !== ':=' || (prev && prev.kind !== 'str' && !['then', 'loop', 'begin', 'else', ';'].includes(prev.lower))) {
			return;
		}
		const semi = this.find(';', k + 2);
		const end = semi === -1 ? this.tokens.length : semi;
		if (end > k + 2) {
			(routine.localAssigns ??= []).push({ target: this.tokens[k].text, value: joinTokens(this.tokens.slice(k + 2, end)), line: this.tokens[k].line });
		}
	}

	/** Records calls found in tokens[from, to). */
	private scanCalls(routine: IriteRoutine, from: number, to: number, conditions: string[]): void {
		for (let k = from; k < to; k++) {
			const t = this.tokens[k];
			if (t.kind !== 'id' || NON_CALL_WORDS.has(t.lower)) {
				continue;
			}
			const next = this.tokens[k + 1];
			const prev = this.tokens[k - 1];
			if (next?.text !== '(' && prev?.text !== '.') {
				this.noteIdRef(routine, t);
				this.noteLiteralAssign(routine, k);
				this.noteLocalAssign(routine, k);
			}
			if (next?.text === '[' && prev?.text !== '.') {
				this.noteIndexAccess(routine, k, conditions);
			}
			if (next?.text === '(') {
				const close = this.matchParen(k + 1);
				const args = close === -1 ? [] : splitArgs(this.tokens.slice(k + 2, close));
				const call: IriteCall = { callee: t.text, args, line: t.line, conditions: [...conditions] };
				if (close !== -1 && this.tokens[close].line > t.line) {
					call.endLine = this.tokens[close].line;
				}
				routine.calls.push(call);
			} else if (next?.text !== ':=' && next?.text !== '.' && prev?.text !== '.' && next?.text !== ':') {
				routine.calls.push({ callee: t.text, args: [], line: t.line, conditions: [...conditions], parameterless: true });
			}
		}
	}

	/** Records `arr[idx] := v` (write) or another use of `arr[idx]` (read) for the array name at token index k. */
	private noteIndexAccess(routine: IriteRoutine, k: number, conditions: string[]): void {
		const t = this.tokens[k];
		const close = this.find(']', k + 2, true);
		if (close === -1) {
			return;
		}
		const index = joinTokens(this.tokens.slice(k + 2, close));
		const stmtEnd = (from: number): number => {
			const semi = this.find(';', from);
			return semi === -1 ? this.tokens.length : semi;
		};
		const access: IriteIndexAccess = { array: t.text, index, line: t.line, write: false };
		const rhs = (from: number): void => {
			const end = stmtEnd(from);
			if (end > from) {
				access.value = joinTokens(this.tokens.slice(from, end));
				const last = this.tokens[end - 1].line;
				if (last > t.line) {
					access.endLine = last;
				}
			}
		};
		if (this.tokens[close + 1]?.text === ':=') {
			access.write = true;
			rhs(close + 2);
		} else {
			let s = k;
			while (s > 0 && !['then', 'loop', 'begin', 'else', ';'].includes(this.tokens[s - 1].lower)) {
				s--;
			}
			let j = s;
			if (this.tokens[j]?.kind === 'id') {
				j++;
				while (this.tokens[j]?.text === '.' && this.tokens[j + 1]?.kind === 'id') {
					j += 2;
				}
				if (this.tokens[j]?.text === ':=' && j < k) {
					access.target = joinTokens(this.tokens.slice(s, j)).replace(/\s+/g, '');
					rhs(j + 1);
				}
			}
		}
		if (conditions.length > 0) {
			access.conditions = [...conditions];
		}
		(routine.indexAccesses ??= []).push(access);
	}

	/** Records one identifier use per name and line. */
	private noteIdRef(routine: IriteRoutine, t: Token): void {
		const refs = (routine.idRefs ??= []);
		if (!refs.some(r => r.line === t.line && r.name.toLowerCase() === t.lower)) {
			refs.push({ name: t.text, line: t.line });
		}
	}

	/** Records `a.b.c := 12;` starting at token index k (the first segment of the path). */
	private noteLiteralAssign(routine: IriteRoutine, k: number): void {
		let j = k + 1;
		let target = this.tokens[k].text;
		while (this.tokens[j]?.text === '.' && this.tokens[j + 1]?.kind === 'id') {
			target += '.' + this.tokens[j + 1].text;
			j += 2;
		}
		const value = this.tokens[j + 1];
		if (this.tokens[j]?.text === ':=' && value?.kind === 'num' && /^\d+$/.test(value.text)) {
			(routine.literalAssigns ??= []).push({ target, value: Number(value.text), line: this.tokens[k].line });
		}
	}

	private matchParen(open: number): number {
		let depth = 0;
		for (let k = open; k < this.tokens.length; k++) {
			const t = this.tokens[k];
			if (t.kind === 'str') {
				continue;
			}
			if (t.text === '(') {
				depth++;
			} else if (t.text === ')' && --depth === 0) {
				return k;
			} else if (t.text === ';') {
				return -1;
			}
		}
		return -1;
	}
}

function closeFrame(frame: Frame | undefined, line: number): void {
	if (frame?.kind === 'loop' && frame.forLoop) {
		frame.forLoop.endLine = line;
	}
}

function splitArgs(tokens: Token[]): string[] {
	const args: Token[][] = [];
	let cur: Token[] = [];
	let depth = 0;
	for (const t of tokens) {
		if (t.kind !== 'str') {
			if (t.text === '(' || t.text === '[') {
				depth++;
			} else if (t.text === ')' || t.text === ']') {
				depth--;
			} else if (t.text === ',' && depth === 0) {
				args.push(cur);
				cur = [];
				continue;
			}
		}
		cur.push(t);
	}
	if (cur.length || args.length) {
		args.push(cur);
	}
	return args.map(joinTokens);
}

function scanIncludes(text: string): IriteInclude[] {
	const out: IriteInclude[] = [];
	let inBlock = false;
	text.split(/\r?\n/).forEach((raw, idx) => {
		const line = raw.replace(/^\uFEFF/, '');
		if (inBlock) {
			inBlock = !line.includes('*)');
			return;
		}
		if (/^\s*\(\*/.test(line) && !line.includes('*)')) {
			inBlock = true;
			return;
		}
		const m = /^\s*#include\s+(.*?)\s*$/i.exec(line);
		if (m) {
			const p = m[1].replace(/\s*--.*$/, '').replace(/^"(.*)"$/, '$1').trim();
			if (p) {
				out.push({ path: p, line: idx + 1 });
			}
		}
	});
	return out;
}

/** Parses one file's raw structure; bare identifiers are still unresolved (see `resolveParameterless`). */
export function parseFileRaw(text: string, file: string): IriteFileModel {
	try {
		return new Parser(text, file).run();
	} catch (e) {
		// Defensive: the parser must never throw on unknown syntax.
		return {
			file, includes: [], databases: [], enums: [], records: [], constants: [], routines: [],
			diagnostics: [{ file, line: 1, message: `Internal parser error: ${(e as Error).message}` }],
		};
	}
}

/**
 * Second pass: keeps parameterless candidates only when they name a known routine,
 * and drops forward declarations superseded by a definition.
 */
export function resolveParameterless(models: IriteFileModel[]): void {
	const known = new Set(models.flatMap(m => m.routines.map(r => r.name.toLowerCase())));
	const defined = new Set(models.flatMap(m => m.routines.filter(r => !r.forward).map(r => r.name.toLowerCase())));
	for (const m of models) {
		m.routines = m.routines.filter(r => !r.forward || !defined.has(r.name.toLowerCase()));
		for (const r of m.routines) {
			r.calls = r.calls.filter(c => !c.parameterless || known.has(c.callee.toLowerCase()));
		}
	}
}
