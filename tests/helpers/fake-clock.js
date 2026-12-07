// A clock and timers a test moves by hand (sync debounce, spot throttle).
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function fakeClock(start = 1_700_000_000_000) {
  const clock = { t: start, queue: [], next: 1 };
  clock.now = () => clock.t;
  clock.timers = {
    setTimeout(fn, ms) { const id = clock.next++; clock.queue.push({ id, at: clock.t + ms, fn }); return id; },
    clearTimeout(id) { clock.queue = clock.queue.filter(item => item.id !== id); }
  };
  clock.advance = async ms => {
    const end = clock.t + ms;
    for (;;) {
      clock.queue.sort((a, b) => a.at - b.at);
      const item = clock.queue[0];
      if (!item || item.at > end) break;
      clock.queue.shift();
      clock.t = item.at;
      await item.fn();
      await settle();
    }
    clock.t = end;
  };
  return clock;
}

module.exports = { fakeClock, settle };
