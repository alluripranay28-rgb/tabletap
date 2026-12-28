import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const board = read('apps/web/src/app/(staff)/kitchen/board.tsx');
const css = read('apps/web/src/app/(staff)/kitchen/kitchen-board.css');
const takeaway = read('apps/web/src/app/(staff)/cashier/takeaway-pos.tsx');

test('printer toggle renders inline, not an absolutely positioned details popover', () => {
  assert.match(board, /aria-expanded=\{printerOpen\}/);
  assert.match(board, /printerOpen && \(\s*<section id="kds-printer-panel"/);
  assert.doesNotMatch(board, /<details className="kds-printer-tools"/);
  assert.doesNotMatch(css, /\.kds-printer-body[^}]*position:\s*absolute/);
});
test('station, status, order type navigation closes printer panel', () => {
  for (const action of ["setKitchenView('dine-in')", "setKitchenView('takeaway')", "setStation('all')", "setStation(s.id)", "setFilter(key)"]) {
    assert.ok(board.includes('setPrinterOpen(false);'+action) || board.includes('setPrinterOpen(false); '+action), action);
  }
});
test('inactive kitchen queue does not retain interactive DOM; takeaway data still fetches', () => {
  assert.match(board, /visible=\{kitchenView==='takeaway'\}/);
  assert.match(board, /kitchenView==='dine-in' && <div>/);
  assert.doesNotMatch(board, /hidden=\{kitchenView/);
  const hiddenReturn = takeaway.indexOf('if(!visible)return null;');
  assert.ok(hiddenReturn > takeaway.indexOf('onActiveCount?.((r.data??[]).length)'));
  assert.match(takeaway, /onActiveCount,visible=true/);
});
test('touch devices avoid nested lane and station scrollers', () => {
  assert.match(css, /screen and \(pointer: coarse\)/);
  assert.match(css, /\.kds-board \.kds-stations[^}]*flex-wrap: wrap; overflow: visible/);
  assert.match(css, /\.kds-board \.kds-ticket-list[^}]*max-height: none; overflow: visible/);
});
