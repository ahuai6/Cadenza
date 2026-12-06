// The overlay lyrics' page (the interface at #desk, ui/DeskLyrics.tsx) on Android: the four things it asks of a host —
// its state, the lines as they come, its state as it changes, and its buttons — over `cadenzaDesk`, the object the
// app's overlay gives this origin (DeskOverlay.kt). It never reaches the host's Node.
//   app → page  {e:'feed', d} the lines and the song's time · {e:'state', d} locked, size, hovered
//   page → app  {op:'hello'} · {op:'lock' | 'smaller' | 'bigger' | 'close'}
(() => {
  const line = window.cadenzaDesk;
  if (!line || window.cadenzaDesktop) return;
  const feeds = new Set(),
    states = new Set();
  let state = { locked: false, size: 34, hovered: true };
  line.addEventListener('message', (m) => {
    let v;
    try {
      v = JSON.parse(String(m.data));
    } catch {
      return;
    }
    if (v.e === 'feed') feeds.forEach((f) => f(v.d));
    else if (v.e === 'state') {
      state = v.d;
      states.forEach((f) => f(state));
    }
  });
  const on = (set) => (f) => {
    set.add(f);
    return () => set.delete(f);
  };
  window.cadenzaDesktop = Object.freeze({
    platform: 'android',
    // (what the interface's modules read as they load, with nothing of the main page's behind it)
    settings: async () => ({ platform: 'android' }),
    onSettings: () => () => {},
    deskState: async () => state,
    onDeskFeed: on(feeds),
    onDeskState: on(states),
    deskOp: async (op) => {
      line.postMessage(JSON.stringify({ op }));
      return true;
    },
  });
  line.postMessage(JSON.stringify({ op: 'hello' }));
})();
