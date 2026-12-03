import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { parseRev } from '../../src/rev';
import { revFixture, v310Lines } from '../rev/fieldbusFixtures';
import { parseFieldbusMessage } from '../../src/fieldbusview/messages';
import { buildFieldbusView } from '../../src/fieldbusview/model';
import { renderFieldbusHtml } from '../../src/fieldbusview/html';

const project = () => {
	const files: Record<string, string> = { 'main.src': 'program main;\n#include a.iri\nbegin\nend;', 'a.iri': 'cSlotA: constant integer := 1;' };
	return loadIriteProject('/p/main.src', f => files[path.basename(f)]);
};
const parse = (t: string) => parseRev(Buffer.from(t, 'latin1').toString('utf8'));
const opts = { nonce: 'abc', cspSource: 'vscode-webview:' };
const noCard = (hardware = '0,0,0,0,0,0') => parse(revFixture({ hardware, fb: [] }));
const withCard = (hardware = '0,0,8,0,0,0') => parse(revFixture({ assembly: 'rev1280.v310.dll', hardware, fb: v310Lines(3) }));
const addSelect = (h: string) => /<select id="addSlot">([\s\S]*?)<\/select>/.exec(h)?.[1] ?? '';
const slotsOf = (h: string) => [...addSelect(h).matchAll(/<option value="(\d)"/g)].map(m => Number(m[1]));

describe('addCard message', () => {
	it('accepts only {type, slot 1..6}', () => {
		expect(parseFieldbusMessage({ type: 'addCard', slot: 2 })).toEqual({ type: 'addCard', slot: 2 });
		expect(parseFieldbusMessage({ type: 'addCard', slot: 6 })).toEqual({ type: 'addCard', slot: 6 });
		const bads: unknown[] = [{ type: 'addCard' }, { type: 'addCard', slot: 0 }, { type: 'addCard', slot: 7 }, { type: 'addCard', slot: 1.5 },
			{ type: 'addCard', slot: '3' }, { type: 'addCard', slot: 3, hardware: '8' }, { type: 'addCard', slot: null }];
		for (const bad of bads) expect(parseFieldbusMessage(bad), JSON.stringify(bad)).toBeUndefined();
	});
});

describe('buildFieldbusView free slots', () => {
	it('lists the HARDWARE slots whose code is 0; none without a .rev', () => {
		expect(buildFieldbusView(project(), noCard('3,0,8,0,0,5')).freeSlots).toEqual([2, 4, 5]);
		expect(buildFieldbusView(project(), withCard()).freeSlots).toEqual([1, 2, 4, 5, 6]);
		expect(buildFieldbusView(project(), undefined).freeSlots).toEqual([]);
	});
});

describe('renderFieldbusHtml add card control', () => {
	it('no card: the dead-end message is replaced by a free-slot selector and an Add button (no edit controls)', () => {
		const h = renderFieldbusHtml(buildFieldbusView(project(), noCard('3,0,8,0,0,5')), opts);
		expect(h).toContain('no FB lines');
		expect(h).not.toContain('nothing to show and editing is unavailable');
		expect(h).toContain('id="addCard"');
		expect(h).toContain('Add fieldbus card');
		expect(slotsOf(h)).toEqual([2, 4, 5]);
		expect(h).toContain('id="addMsg"');
		expect(h).not.toContain('id="editToggle"');
		expect(h).not.toMatch(/data-key=/);
		expect(h).toContain('id="map"');
	});

	it('no free slot says so and offers no button', () => {
		const h = renderFieldbusHtml(buildFieldbusView(project(), noCard('3,5,8,4,1,15')), opts);
		expect(h).toContain('No free option slot');
		expect(h).not.toContain('id="addCard"');
		expect(h).not.toContain('id="addSlot"');
	});

	it('missing HARDWARE or no .rev: explains, no button', () => {
		const noHw = parse(revFixture({ hardware: '0,0', fb: [] }));
		const h = renderFieldbusHtml(buildFieldbusView(project(), noHw), opts);
		expect(h).toContain('HARDWARE');
		expect(h).not.toContain('id="addCard"');
		expect(renderFieldbusHtml(buildFieldbusView(project(), undefined), opts)).not.toContain('id="addCard"');
	});

	it('a blocked write target (ambiguous .rev) disables the control with the reason', () => {
		const h = renderFieldbusHtml(buildFieldbusView(project(), noCard()), { ...opts, addCardBlocked: 'Several .rev files make the write target ambiguous' });
		expect(h).toContain('Several .rev files make the write target ambiguous');
		expect(h).not.toContain('id="addCard"');
	});

	it('with cards: edit stays and a secondary control offers only the other free slots', () => {
		const h = renderFieldbusHtml(buildFieldbusView(project(), withCard(), 3), opts);
		expect(h).toContain('id="editToggle"');
		expect(h).toContain('id="addCard"');
		expect(slotsOf(h)).toEqual([1, 2, 4, 5, 6]);
		expect(h).toContain('addCard');
		expect(h.split('id="addCard"')).toHaveLength(2);
	});

	it('the script sends only the addCard message with the chosen slot; unverified note is shown', () => {
		const h = renderFieldbusHtml(buildFieldbusView(project(), noCard()), opts);
		expect(h).toContain("send({type:'addCard', slot:Number($('addSlot').value)})");
		expect(h).toMatch(/unverified/i);
		expect(h).toContain("m.type === 'addResult'");
	});
});
