const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { getOverlayShapeRects } = require('../src/main/overlay-shape');

const WIDTH = 96;
const HEIGHT = 34;

function covers(rects, x, y) {
  return rects.some(
    (rect) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height,
  );
}

function distanceToPill(x, y, scale) {
  const radius = (HEIGHT * scale) / 2;
  const halfStraight = (WIDTH * scale) / 2 - radius;
  const dx = Math.max(0, Math.abs(x - WIDTH / 2) - halfStraight);
  return Math.hypot(dx, y - HEIGHT / 2) - radius;
}

for (const scale of [0.05, 0.1, 0.35, 0.5, 0.73, 1]) {
  const rects = getOverlayShapeRects(WIDTH, HEIGHT, scale);
  for (const rect of rects) {
    assert(Object.values(rect).every(Number.isInteger), 'rects use whole pixels');
    assert(rect.width > 0 && rect.height > 0, 'rects are not empty');
    assert(rect.x >= 0 && rect.y >= 0, 'rects start inside the window');
    assert(rect.x + rect.width <= WIDTH && rect.y + rect.height <= HEIGHT, 'rects end inside it');
  }

  for (let y = 0.125; y < 64; y += 0.25) {
    for (let x = 0.125; x < WIDTH; x += 0.25) {
      const distance = distanceToPill(x, y, scale);
      if (distance <= 0) {
        assert(covers(rects, x, y), `pill pixel ${x},${y} is clipped at scale ${scale}`);
      } else if (distance > Math.SQRT2) {
        assert(!covers(rects, x, y), `shape bleeds to ${x},${y} at scale ${scale}`);
      }
    }
  }
}

// The renderer grows the native shape immediately and shrinks it after the transition.
const overlaySource = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'overlay.js'),
  'utf8',
);
const sent = [];
const timers = new Map();
let nextTimer = 1;
const element = () => ({
  querySelectorAll: () => Array.from({ length: 11 }, () => ({ style: {} })),
  dataset: {},
  classList: { toggle() {} },
  setAttribute() {},
});
const context = {
  document: {
    getElementById: element,
    documentElement: { style: { setProperty() {} } },
  },
  window: {
    createFeedbackAudioController: () => ({}),
    requestAnimationFrame: () => 1,
    setTimeout: (callback) => {
      timers.set(nextTimer, callback);
      return nextTimer++;
    },
    clearTimeout: (id) => timers.delete(id),
    flowOverlay: { setShapeScale: (scale) => sent.push(scale) },
  },
};
const runTimers = () => {
  const callbacks = [...timers.values()];
  timers.clear();
  callbacks.forEach((callback) => callback());
};
vm.createContext(context);
vm.runInContext(overlaySource.replace(/bootstrap\(\);\s*$/, ''), context);

const idle = { phase: 'idle', overlayScale: 100, overlayDynamicSize: true };
const listening = { ...idle, phase: 'listening' };
context.renderOverlay(idle);
context.renderOverlay(idle);
assert.deepStrictEqual(sent, [], 'shrinking waits for the transition');
assert.strictEqual(timers.size, 1, 'repeated renders do not restart the wait');
runTimers();
assert.deepStrictEqual(sent, [0.5]);
context.renderOverlay(listening);
assert.deepStrictEqual(sent, [0.5, 1], 'growing is immediate');
context.renderOverlay(idle);
context.renderOverlay(listening);
runTimers();
assert.strictEqual(sent[sent.length - 1], 1, 'a cancelled shrink never clips the full pill');

console.log('overlay-shape-ok');
