const assert = require('node:assert/strict');
const { setImmediate: settle } = require('node:timers/promises');
const { mock } = require('node:test');
const { createFeedbackAudioController } = require('../src/renderer/feedback-audio');

function fixture(overrides = {}) {
  const contexts = [];
  const nodes = [];
  const loads = [];
  const failures = [];
  const keepers = [];
  const controller = createFeedbackAudioController({
    sources: { start: 'start.mp3', system: 'system.mp3' },
    createContext() {
      const context = {
        state: 'running',
        close: async () => { context.state = 'closed'; },
        createGain: () => ({ gain: {}, connect() {} }),
        createConstantSource() {
          const node = {
            offset: {}, connect(target) { node.target = target; }, disconnect() {},
            start() { keepers.push(node); }, stop() { node.stopped = true; },
          };
          return node;
        },
        createBufferSource() {
          const node = {
            connect() {}, disconnect() {},
            start() { nodes.push(node); },
            stop() { node.stopped = true; },
          };
          return node;
        },
      };
      contexts.push(context);
      return context;
    },
    loadBuffer: async (_, url) => { loads.push(url); return url; },
    onPlaybackFailure: error => failures.push(error),
    ...overrides,
  });
  return { controller, contexts, nodes, loads, failures, keepers };
}

async function run() {
  const { controller, contexts, nodes, loads } = fixture();
  controller.queueSound('start');
  await settle();
  controller.queueSound('system', { interrupt: true });
  await settle();
  assert(nodes[0].stopped);
  assert.equal(nodes[1].buffer, 'system.mp3');
  controller.resetOutput();
  await settle();
  assert.equal(contexts[0].state, 'closed');
  assert.equal(contexts.length, 2);
  assert(nodes[1].stopped);
  assert.equal(nodes[2].buffer, 'system.mp3');
  nodes[2].onended();
  controller.queueSound('start');
  await settle();
  assert.equal(contexts.length, 2, 'successive cues reuse the default output');
  assert.deepEqual(loads, ['start.mp3', 'system.mp3'], 'samples are decoded once');
  controller.setEnabled(false);
  controller.queueSound('start');
  await settle();
  assert(nodes[3].stopped);
  assert.equal(nodes.length, 4);
  controller.destroy();

  let finishDecode;
  const delayed = fixture({ loadBuffer: (_, url) => url === 'start.mp3'
    ? new Promise(resolve => { finishDecode = resolve; }) : Promise.resolve(url) });
  delayed.controller.queueSound('start');
  delayed.controller.queueSound('system', { interrupt: true });
  finishDecode('start.mp3');
  await settle();
  assert.deepEqual(delayed.nodes.map(node => node.buffer), ['system.mp3']);
  delayed.controller.destroy();

  let attempts = 0;
  const rejected = fixture({ loadBuffer: async (_, url) => {
    if (url === 'start.mp3' && ++attempts === 1) throw new Error('decode failed');
    return url;
  } });
  rejected.controller.queueSound('start');
  await settle();
  assert.equal(rejected.failures.length, 1);
  assert(rejected.failures[0].willRetry);
  assert.equal(rejected.nodes.length, 1);
  rejected.controller.destroy();

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const stalled = fixture({ watchdogMs: 100 });
    stalled.controller.queueSound('start');
    stalled.controller.queueSound('system');
    await settle();
    mock.timers.tick(100);
    await settle();
    mock.timers.tick(100);
    await settle();
    assert.deepEqual(stalled.failures.map(f => f.willRetry), [true, false]);
    assert.equal(stalled.nodes.at(-1).buffer, 'system.mp3');
    stalled.controller.destroy();

    const awake = fixture({ keepAwakeMs: 1000 });
    awake.controller.keepAwake();
    assert.equal(awake.keepers.length, 1, 'waking starts an inaudible keep-alive');
    assert(awake.keepers[0].offset.value > 0 && awake.keepers[0].offset.value < 1e-4);
    assert.equal(awake.keepers[0].target, awake.contexts[0].destination);
    mock.timers.tick(900);
    awake.controller.queueSound('start');
    await settle();
    mock.timers.tick(900);
    assert(!awake.keepers[0].stopped, 'cues extend the keep-alive window');
    assert.equal(awake.keepers.length, 1, 'one keep-alive per output');
    mock.timers.tick(100);
    assert(awake.keepers[0].stopped, 'the output may sleep after the window');
    awake.controller.keepAwake();
    awake.controller.resetOutput();
    assert(awake.keepers[1].stopped);
    assert.equal(awake.keepers.length, 3, 'a reset keeps the new output awake');
    awake.controller.setEnabled(false);
    assert(awake.keepers[2].stopped, 'disabling sounds releases the output');
    awake.controller.keepAwake();
    assert.equal(awake.keepers.length, 3);
    awake.controller.destroy();
  } finally {
    mock.timers.reset();
  }
  console.log('PASS: preloaded feedback, interruption, device changes, retry, and watchdog recovery, keep-awake.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
