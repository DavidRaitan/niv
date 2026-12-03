const test = require("node:test");
const assert = require("node:assert/strict");
const Follow = require("../follow-controller.js");

test("manual browsing suspends follow without changing reading state", () => {
  let reading = true, changes = 0;
  const follow = Follow.create({ isReading: () => reading, onChange: () => changes++ });
  assert.equal(follow.suspendFollow(), true);
  assert.equal(follow.isFollowing(), false);
  assert.equal(reading, true);
  assert.equal(changes, 1);
  assert.equal(follow.suspendFollow(), false);
  reading = false;
  follow.reset();
  assert.equal(follow.suspendFollow(), false);
});

test("returning uses the latest spoken offset and restores follow", async () => {
  let returned;
  const follow = Follow.create({ isReading: () => true, onReturn: offset => { returned = offset; } });
  follow.setCurrentOffset(417);
  follow.suspendFollow();
  await follow.resumeFollow();
  assert.equal(follow.isFollowing(), true);
  assert.equal(returned, 417);
});

test("programmatic scroll windows are explicit and expire", () => {
  let time = 100;
  const follow = Follow.create({ now: () => time });
  follow.markProgrammatic(900);
  assert.equal(follow.isProgrammaticScroll(), true);
  assert.equal(follow.suspendFollow(), true, "direct user input still wins during a smooth auto-scroll");
  time = 1001;
  assert.equal(follow.isProgrammaticScroll(), false);
});

test("split-screen tabs keep independent follow state", () => {
  const left = Follow.create({ isReading: () => true });
  const right = Follow.create({ isReading: () => true });
  left.suspendFollow();
  assert.equal(left.isFollowing(), false);
  assert.equal(right.isFollowing(), true);
});

test("reset restores follow without losing the useful spoken offset", () => {
  const follow = Follow.create({ isReading: () => true });
  follow.setCurrentOffset(93);
  follow.suspendFollow();
  follow.reset();
  assert.equal(follow.isFollowing(), true);
  assert.equal(follow.getCurrentOffset(), 93);
});

test("scroll keys distinguish navigation from editing", () => {
  assert.equal(Follow.isScrollKey("PageDown", true), true);
  assert.equal(Follow.isScrollKey("ArrowDown", false), true);
  assert.equal(Follow.isScrollKey("ArrowDown", true), false);
  assert.equal(Follow.isScrollKey(" ", true), false);
  assert.equal(Follow.isScrollKey("a", false), false);
});
