/** View model of the Fieldbus Suite panel: card (S1) + inferred map (S2/S3). Pure, no `vscode` import. */
import { compareSizeWithMap, fieldbusCardConfig, inferFieldbusMap } from '../fieldbus';
import type { FieldbusInference, FieldbusMessage, FieldbusSizeInterpretation, SizeComparison } from '../fieldbus';
import type { IriteProjectModel } from '../irite';
import type { RevModel } from '../rev';
import { fieldbusRaw, fieldbusSpecs, readFieldbusCards } from '../rev/fieldbus';
import { freeHardwareSlots } from '../rev/fieldbusAdd';
import type { FieldbusCard, FieldKind } from '../rev/fieldbus';
import type { SwapMode } from '../modbus/decode';
import { liveRange } from './live';

export interface FieldView {
	key: string;
	kind: FieldKind;
	/** Stored value, or the model default when the line is absent. */
	value: string;
	editable: boolean;
	/** The card has a line for it (only present lines are written). */
	present: boolean;
	enum?: readonly string[];
	min?: number;
	max?: number;
}

export interface CardView {
	slot: number;
	keySet: string;
	hardwareCode?: number;
	fields: FieldView[];
	/** Keys present in the file that the model does not know (shown read-only). */
	unknownKeys: { key: string; value: string }[];
	warnings: string[];
}

export interface FieldbusView {
	cards: { slot: number; keySet: string }[];
	selected?: CardView;
	/** Option slots whose `HARDWARE` code is 0 (a card can be added there); empty without a .rev or a valid HARDWARE line. */
	freeSlots: number[];
	map: FieldbusInference;
	/** Swap mapped from the selected card (`None|Byte|Word|Both`). */
	configSwap?: SwapMode;
	configWarnings: string[];
	/** Messages of the selected card (warnings and info: size unit, interpretations); empty without a card. */
	cardMessages: FieldbusMessage[];
	/** Both readings of each side's stored size (never picks one). */
	sizeInterpretations: FieldbusSizeInterpretation[];
	/** Each reading against the inferred span of the port map of the matching direction. */
	sizeVsMap: SizeComparison[];
	/** Modicon address of the first inferred toMaster register, to prefill the probe base. */
	probeBase?: number;
	/** `FB.NETWORK.IPADDRESS` of the selected card when set and not 0.0.0.0, else ''. */
	defaultHost: string;
	/** Raw `ConfigHash` header of the file, shown for reference. */
	configHash?: string;
}

function cardView(card: FieldbusCard): CardView {
	const specs = fieldbusSpecs(card.keySet);
	const known = new Set(specs.map(s => s.key));
	return {
		slot: card.slot,
		keySet: card.keySet,
		hardwareCode: card.hardwareCode,
		fields: specs.map(s => {
			const raw = fieldbusRaw(card, s.key);
			const f: FieldView = { key: s.key, kind: s.kind, value: raw ?? s.default, editable: s.editable && raw !== undefined, present: raw !== undefined };
			if (s.enum) f.enum = s.enum;
			if (s.min !== undefined) f.min = s.min;
			if (s.max !== undefined) f.max = s.max;
			return f;
		}),
		unknownKeys: card.keys.filter(k => !known.has(k.key)).map(k => ({ key: k.key, value: k.value })),
		warnings: [],
	};
}

export function buildFieldbusView(project: IriteProjectModel, rev: RevModel | undefined, slot?: number): FieldbusView {
	const cards = rev ? readFieldbusCards(rev) : [];
	const card = cards.find(c => c.slot === slot) ?? cards[0];
	const mapping = card ? fieldbusCardConfig(card) : undefined;
	const map = inferFieldbusMap(project, mapping?.config ?? {});
	const selected = card ? cardView(card) : undefined;
	const ip = selected?.fields.find(f => f.key === 'FB.NETWORK.IPADDRESS')?.value.trim() ?? '';
	const view: FieldbusView = {
		cards: cards.map(c => ({ slot: c.slot, keySet: c.keySet })),
		map,
		freeSlots: rev ? freeHardwareSlots(rev) : [],
		configWarnings: mapping?.warnings ?? [],
		cardMessages: mapping?.messages ?? [],
		sizeInterpretations: mapping?.sizeInterpretations ?? [],
		sizeVsMap: map.ports.flatMap(p => compareSizeWithMap(mapping?.sizeInterpretations ?? [], p)),
		defaultHost: ip && ip !== '0.0.0.0' ? ip : '',
	};
	if (selected) view.selected = selected;
	const base = liveRange(map)?.modicon;
	if (base !== undefined) view.probeBase = base;
	if (mapping?.config.swap) view.configSwap = mapping.config.swap;
	if (rev?.header.configHash !== undefined) view.configHash = rev.header.configHash;
	return view;
}
