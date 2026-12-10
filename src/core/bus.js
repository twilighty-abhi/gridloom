// Tiny synchronous event bus. Listener errors are caught and logged so one
// broken module cannot break the others.
const listeners = new Map();

export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => listeners.get(evt)?.delete(fn);
  },
  once(evt, fn) {
    const off = bus.on(evt, (p) => { off(); fn(p); });
    return off;
  },
  off(evt, fn) { listeners.get(evt)?.delete(fn); },
  emit(evt, payload) {
    const set = listeners.get(evt);
    if (set) for (const fn of [...set]) {
      try { fn(payload); } catch (err) { console.error(`[bus] listener for "${evt}" failed:`, err); }
    }
    const all = listeners.get('*');
    if (all && evt !== '*') for (const fn of [...all]) {
      try { fn({ evt, payload }); } catch (err) { console.error('[bus] * listener failed', err); }
    }
  },
};

// ---- render scheduling: coalesce many change events into one frame ----
let renderQueued = false;
export function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  const run = () => { renderQueued = false; bus.emit('render'); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}
