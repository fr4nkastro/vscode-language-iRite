/** Plain JSON-serializable model of an iRite project. No `vscode` imports. */

export interface Located {
	file: string;
	/** 1-based line */
	line: number;
}

export interface IriteField {
	name: string;
	type: string;
}

export interface IriteDatabase extends Located {
	typeName: string;
	alias: string;
	fields: IriteField[];
}

export interface IriteEnum extends Located {
	name: string;
	members: string[];
}

export interface IriteRecord extends Located {
	name: string;
	fields: IriteField[];
}

export interface IriteConstant extends Located {
	name: string;
	type: string;
	value: string;
	/** Trailing `-- ...` comment on the line where the declaration ends (additive; absent when none). */
	comment?: string;
}

/** `type T is array[bounds] of E;` (additive; bounds kept as written, e.g. `32` or `1..N`). */
export interface IriteArrayType extends Located {
	name: string;
	bounds: string;
	elementType: string;
}

/** `arr[index] := value;` (write) or any other use of `arr[index]` (read) inside a routine body. */
export interface IriteIndexAccess {
	/** Array identifier as written. */
	array: string;
	/** Index expression text (whitespace-normalized). */
	index: string;
	line: number;
	/** Last line of the statement when it spans several lines. */
	endLine?: number;
	write: boolean;
	/** Write: right-hand side. Read: right-hand side of the enclosing `lhs := ...` statement, when there is one. */
	value?: string;
	/** Read only: dotted left-hand side of the enclosing assignment, when there is one. */
	target?: string;
	/** Enclosing if/elsif/else conditions, outermost first, same shape as `IriteCall.conditions` (additive; absent when none). */
	conditions?: string[];
}

/** `for v := from to to [by step] loop ... end loop;` (additive; bounds kept as written). */
export interface IriteForLoop {
	var: string;
	from: string;
	to: string;
	by?: string;
	/** Line of the `for` keyword. */
	line: number;
	/** Line of the matching `end loop` (absent when the loop is not closed). */
	endLine?: number;
}

/** `name := expr;` with a plain identifier on the left (additive; not the `for` head, not fields/indexes). */
export interface IriteLocalAssign {
	target: string;
	/** Right-hand side text (whitespace-normalized). */
	value: string;
	line: number;
}

export interface IriteCall {
	callee: string;
	/** Raw argument text (whitespace-normalized), split on top-level commas. */
	args: string[];
	line: number;
	/** Line of the closing parenthesis when the call spans several lines (additive). */
	endLine?: number;
	/**
	 * Enclosing if/elsif/else conditions, outermost first.
	 * - `if`/`elsif` branch: the branch's own condition text (earlier branches are NOT negated).
	 * - `else` branch: `not (<c1> or <c2> ...)` over every earlier branch condition of that chain.
	 */
	conditions: string[];
	/** True when written without parentheses (resolved against known routine names). */
	parameterless?: boolean;
}

/** A bare identifier used inside a routine body (not a call, not a field after `.`): arguments, conditions, assignments. */
export interface IriteIdRef {
	/** Identifier as written. */
	name: string;
	line: number;
}

/** `Path.To.Field := 12;` with a numeric literal on the right (used to resolve screen numbers). */
export interface IriteLiteralAssign {
	/** Dotted left-hand side as written, whitespace removed. */
	target: string;
	value: number;
	line: number;
}

export interface IriteRoutine extends Located {
	kind: 'procedure' | 'function' | 'handler';
	name: string;
	params: IriteField[];
	returnType?: string;
	startLine: number;
	endLine: number;
	calls: IriteCall[];
	/** Identifier uses in the body, one per name and line (additive; absent on hand-built routines). */
	idRefs?: IriteIdRef[];
	/** Numeric literal assignments in the body (additive; absent on hand-built routines). */
	literalAssigns?: IriteLiteralAssign[];
	/** `arr[index]` accesses in the body (additive; absent when none). */
	indexAccesses?: IriteIndexAccess[];
	/** `for` loops in the body (additive; absent when none). */
	forLoops?: IriteForLoop[];
	/** `ident := expr;` statements in the body (additive; absent when none). */
	localAssigns?: IriteLocalAssign[];
	/** Declaration without a body (forward/external). */
	forward?: boolean;
}

export interface IriteInclude {
	/** Path as written, backslashes preserved. */
	path: string;
	line: number;
}

export interface IriteDiagnostic {
	file: string;
	line: number;
	message: string;
}

export interface IriteFileModel {
	file: string;
	includes: IriteInclude[];
	databases: IriteDatabase[];
	enums: IriteEnum[];
	records: IriteRecord[];
	constants: IriteConstant[];
	routines: IriteRoutine[];
	diagnostics: IriteDiagnostic[];
	/** Array type declarations (additive; absent when none). */
	arrayTypes?: IriteArrayType[];
}

export interface IriteProjectModel {
	mainSrc: string;
	/** Files in include (declaration) order, main.src first. */
	files: string[];
	databases: IriteDatabase[];
	enums: IriteEnum[];
	records: IriteRecord[];
	constants: IriteConstant[];
	routines: IriteRoutine[];
	diagnostics: IriteDiagnostic[];
	/** Array type declarations (additive; absent when none). */
	arrayTypes?: IriteArrayType[];
}
