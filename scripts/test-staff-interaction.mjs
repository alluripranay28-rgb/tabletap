import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { acquireSheetLock } from '../apps/web/src/lib/sheet-lock.ts';

const fake = (overflow = '') => ({ body: { style: { overflow } } });
test('single dialog restores original overflow', () => {
  const doc = fake('auto'); const lock = acquireSheetLock(doc);
  assert.equal(doc.body.style.overflow, 'hidden'); assert.equal(lock.isTop(), true);
  lock.release(); assert.equal(doc.body.style.overflow, 'auto');
});
test('nested dialogs close in reverse order', () => {
  const doc = fake(); const a = acquireSheetLock(doc); const b = acquireSheetLock(doc);
  assert.equal(a.isTop(), false); assert.equal(b.isTop(), true);
  b.release(); assert.equal(doc.body.style.overflow, 'hidden'); assert.equal(a.isTop(), true);
  a.release(); assert.equal(doc.body.style.overflow, '');
});
test('out-of-order cleanup cannot leave a stuck scroll lock', () => {
  const doc = fake('scroll'); const a = acquireSheetLock(doc); const b = acquireSheetLock(doc);
  a.release(); assert.equal(doc.body.style.overflow, 'hidden'); assert.equal(b.isTop(), true);
  b.release(); assert.equal(doc.body.style.overflow, 'scroll');
});
test('duplicate cleanup and repeat dialog cycles are safe', () => {
  const doc = fake(); const a = acquireSheetLock(doc); a.release();
  const b = acquireSheetLock(doc); a.release(); assert.equal(doc.body.style.overflow, 'hidden');
  b.release(); b.release(); assert.equal(doc.body.style.overflow, '');
});
test('initially locked documents remain locked', () => {
  const doc = fake('hidden'); acquireSheetLock(doc).release();
  assert.equal(doc.body.style.overflow, 'hidden');
});
test('separate documents have independent locks', () => {
  const a = fake('auto'), b = fake('scroll');
  const x = acquireSheetLock(a), y = acquireSheetLock(b);
  x.release(); assert.equal(a.body.style.overflow, 'auto'); assert.equal(b.body.style.overflow, 'hidden');
  assert.equal(y.isTop(), true); y.release(); assert.equal(b.body.style.overflow, 'scroll');
});
test('sheet locks only for mount lifetime and does not scroll on focus', () => {
  const s = readFileSync(new URL('../apps/web/src/components/sheet.tsx', import.meta.url), 'utf8');
  assert.match(s, /acquireSheetLock\(document\)/);
  assert.match(s, /focus\(\{ preventScroll: true \}\)/);
  assert.match(s, /lock\.release\(\);\s*\};\s*\}, \[\]\);/);
});
