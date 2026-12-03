(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivFollowController = api;
})(globalThis, function () {
  "use strict";

  function isScrollKey(key, editable = false) {
    if (["PageUp", "PageDown"].includes(key)) return true;
    if (!["Home", "End", "ArrowUp", "ArrowDown", " "].includes(key)) return false;
    return !editable;
  }

  function create(options = {}) {
    let following = true;
    let currentOffset = 0;
    let programmaticUntil = 0;
    const now = options.now || (() => performance.now());

    function changed() { options.onChange?.(following); }
    function setCurrentOffset(offset) {
      if (Number.isFinite(offset)) currentOffset = Math.max(0, offset);
    }
    function suspendFollow() {
      if (!following || options.isReading?.() === false) return false;
      following = false;
      changed();
      return true;
    }
    async function resumeFollow(returnToReading = true) {
      const stateChanged = !following;
      following = true;
      if (stateChanged) changed();
      if (returnToReading) return options.onReturn?.(currentOffset);
    }
    function reset() {
      const stateChanged = !following;
      following = true;
      programmaticUntil = 0;
      if (stateChanged) changed();
    }
    function markProgrammatic(duration = 900) {
      programmaticUntil = Math.max(programmaticUntil, now() + duration);
    }
    return {
      suspendFollow,
      resumeFollow,
      isFollowing: () => following,
      setCurrentOffset,
      getCurrentOffset: () => currentOffset,
      markProgrammatic,
      isProgrammaticScroll: () => now() < programmaticUntil,
      reset
    };
  }

  return { create, isScrollKey };
});
