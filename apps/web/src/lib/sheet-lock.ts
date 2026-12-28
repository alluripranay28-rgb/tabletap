// Keep the original body scroll setting until the last mounted sheet closes.
// Cleanup order is not guaranteed when navigating or replacing stacked sheets.
type LockState = { original: string; body: HTMLElement; stack: symbol[] };
const locks = new WeakMap<Document, LockState>();

export function acquireSheetLock(doc: Document) {
  let state = locks.get(doc);
  if (!state) {
    state = { original: doc.body.style.overflow, body: doc.body, stack: [] };
    locks.set(doc, state);
    state.body.style.overflow = 'hidden';
  }
  const held = state;
  const token = Symbol();
  held.stack.push(token);
  let released = false;
  return {
    isTop: () => !released && held.stack[held.stack.length - 1] === token,
    release() {
      if (released) return;
      released = true;
      const index = held.stack.indexOf(token);
      if (index >= 0) held.stack.splice(index, 1);
      if (!held.stack.length) {
        held.body.style.overflow = held.original;
        locks.delete(doc);
      }
    },
  };
}
