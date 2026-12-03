import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { loadIriteProject } from '../../src/irite';
import { parseRev } from '../../src/rev';
import { revFixture, v310Lines } from '../rev/fieldbusFixtures';
import { buildFieldbusLabels, explicitRevArg, fieldbusSlotsLabel, renderRevPicker, REV_PICKER_SCRIPT } from '../../src/fieldbusview/revPicker';
import { parseFieldbusMessage } from '../../src/fieldbusview/messages';
import { buildFieldbusView } from '../../src/fieldbusview/model';
import { renderFieldbusHtml } from '../../src/fieldbusview/html';
import { renderErdHtml } from '../../src/erd/erdHtml';
import { listRevFiles } from '../../src/revselect/revSelection';

const text = (fb: string[]) => Buffer.from(revFixture({ assembly: 'rev1280.v310.dll', fb }), 'latin1');
const entries = listRevFiles('/p', () => ['scale.a.rev', 'scale.b.rev', 'main.rev']);

describe('fieldbusSlotsLabel', () => {
	it('names the slots', () => {
		expect(fieldbusSlotsLabel([1])).toBe('fieldbus: slot 1');
		expect(fieldbusSlotsLabel([3, 1])).toBe('fieldbus: slots 1, 3');
		expect(fieldbusSlotsLabel([])).toBe('no fieldbus card');
	});
});

describe('buildFieldbusLabels', () => {
	it('labels each file by the FB slots it carries, and unreadable files', () => {
		const files: Record<string, Buffer> = {
			[path.join('/p', 'main.rev')]: text([...v310Lines(1)]),
			[path.join('/p', 'scale.a.rev')]: text([...v310Lines(1), ...v310Lines(3)]),
			[path.join('/p', 'scale.b.rev')]: text([]),
		};
		const labels = buildFieldbusLabels(entries, f => files[f]);
		expect(labels[path.join('/p', 'main.rev')]).toBe('fieldbus: slot 1');
		expect(labels[path.join('/p', 'scale.a.rev')]).toBe('fieldbus: slots 1, 3');
		expect(labels[path.join('/p', 'scale.b.rev')]).toBe('no fieldbus card');
		const broken = buildFieldbusLabels(entries, () => { throw new Error('EACCES'); });
		expect(Object.values(broken)).toEqual(['unreadable', 'unreadable', 'unreadable']);
	});
});

describe('dropdown HTML', () => {
	const files: Record<string, string> = { 'main.src': 'program main;\nbegin\nend;' };
	const project = loadIriteProject('/p/main.src', f => files[path.basename(f)]);
	const rev = parseRev(text(v310Lines(1)).toString('utf8'));
	const labels = { [entries[2].path]: 'fieldbus: slot 1' };
	const picker = renderRevPicker(entries, entries[2].path, labels);

	it('Fieldbus Suite shows the dropdown with the selected file, its label and the script', () => {
		const html = renderFieldbusHtml(buildFieldbusView(project, rev), { nonce: 'n', cspSource: 'v:', revPicker: picker });
		expect(html).toContain('<select id="revSelect"');
		expect(html).toMatch(/<option value="[^"]*scale\.b\.rev" selected>scale\.b\.rev — fieldbus: slot 1<\/option>/);
		expect(html.indexOf('revSelect')).toBeLessThan(html.indexOf('id="card"'));
		expect(html).toContain(REV_PICKER_SCRIPT);
	});

	it('ERD shows the dropdown with the selected file at the top, without fieldbus labels', () => {
		const html = renderErdHtml({ tables: [], relations: [], diagnostics: [] }, { nonce: 'n', cspSource: 'v:', title: 't', revPicker: { entries, selected: entries[1].path } });
		expect(html).toMatch(/<option value="[^"]*scale\.a\.rev" selected>scale\.a\.rev<\/option>/);
		expect(html).toContain(REV_PICKER_SCRIPT);
		expect(html.indexOf('revSelect')).toBeLessThan(html.indexOf('id="diagram-view"'));
	});

	it('ERD without a picker renders as before', () => {
		const html = renderErdHtml({ tables: [], relations: [], diagnostics: [] }, { nonce: 'n', cspSource: 'v:', title: 't' });
		expect(html).not.toContain('revSelect"');
	});
});

describe('selectRev message', () => {
	it('is validated by the shared parser', () => {
		expect(parseFieldbusMessage({ type: 'selectRev', path: '/p/main.rev' })).toEqual({ type: 'selectRev', path: '/p/main.rev' });
		expect(parseFieldbusMessage({ type: 'selectRev', path: '/p/main.txt' })).toBeUndefined();
		expect(parseFieldbusMessage({ type: 'selectRev' })).toBeUndefined();
		expect(parseFieldbusMessage({ type: 'selectRev', path: '/p/a.rev', extra: 1 })).toBeUndefined();
	});
	it('keeps the previous messages (selectSlot, save)', () => {
		expect(parseFieldbusMessage({ type: 'selectSlot', slot: 2 })).toEqual({ type: 'selectSlot', slot: 2 });
		expect(parseFieldbusMessage({ type: 'save' })).toEqual({ type: 'save' });
	});
});

describe('explicitRevArg', () => {
	it('takes only a .rev file Uri', () => {
		expect(explicitRevArg({ fsPath: 'C:\p\a.REV' })).toBe('C:\p\a.REV');
		expect(explicitRevArg({ fsPath: 'C:\p\main.src' })).toBeUndefined();
		expect(explicitRevArg(undefined)).toBeUndefined();
	});
});
