(function exposeFeedbackAudioController(root, factory) {
  const createFeedbackAudioController = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = { createFeedbackAudioController };
  }
  if (root) root.createFeedbackAudioController = createFeedbackAudioController;
})(typeof globalThis === 'undefined' ? null : globalThis, () => {
  function createFeedbackAudioController(options = {}) {
    const sources = options.sources || {};
    const createContext = options.createContext || (() => new AudioContext({ latencyHint: 'interactive' }));
    const loadBuffer = options.loadBuffer || (async (context, url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Cannot load feedback sound: ${url}`);
      return context.decodeAudioData(await response.arrayBuffer());
    });
    const buffers = new Map();
    const queue = [];
    let context = null;
    let gain = null;
    let active = null;
    let enabled = true;
    let destroyed = false;

    function openOutput() {
      if (context) return;
      // The implicit default device follows output changes. Share one interactive
      // stream so playing a short cue doesn't have to reopen the headset.
      context = createContext();
      gain = context.createGain();
      gain.gain.value = options.volume ?? 0.25;
      gain.connect(context.destination);
    }

    function closeOutput() {
      if (context) context.close().catch(() => {});
      context = null;
      gain = null;
    }

    function bufferFor(key) {
      if (!buffers.has(key)) {
        const pending = loadBuffer(context, sources[key]).catch(error => {
          buffers.delete(key);
          throw error;
        });
        buffers.set(key, pending);
      }
      return buffers.get(key);
    }

    function stopActive() {
      const item = active;
      active = null;
      if (!item) return;
      clearTimeout(item.timer);
      if (item.node) {
        item.node.onended = null;
        item.node.stop();
        item.node.disconnect();
      }
    }

    function recover(item, reason) {
      if (active !== item) return;
      stopActive();
      closeOutput();
      const willRetry = item.attempt === 0;
      if (willRetry) queue.unshift({ key: item.key, attempt: 1 });
      try {
        options.onPlaybackFailure?.({ soundKey: item.key, reason, willRetry });
      } catch (_error) {
        // A diagnostic callback must not interrupt playback recovery.
      }
      drain();
    }

    async function drain() {
      if (!enabled || destroyed || active || !queue.length) return;
      const item = queue.shift();
      active = item;
      item.timer = setTimeout(() => recover(item, 'watchdog-timeout'), options.watchdogMs || 4000);
      try {
        openOutput();
        const [buffer] = await Promise.all([
          bufferFor(item.key),
          context.state === 'running' ? undefined : context.resume(),
        ]);
        // A device reset or interrupt can arrive while the sample is decoding.
        if (active !== item) return;
        const node = context.createBufferSource();
        node.buffer = buffer;
        node.connect(gain);
        node.onended = () => {
          if (active !== item) return;
          clearTimeout(item.timer);
          node.disconnect();
          active = null;
          drain();
        };
        node.start();
        item.node = node;
      } catch (_error) {
        recover(item, 'play-failed');
      }
    }

    function stopAll() {
      queue.length = 0;
      stopActive();
    }

    function queueSound(key, { interrupt = false } = {}) {
      if (!enabled || destroyed || !Object.hasOwn(sources, key)) return;
      if (interrupt) stopAll();
      queue.push({ key, attempt: 0 });
      drain();
    }

    function resetOutput() {
      if (destroyed) return;
      if (active) queue.unshift({ key: active.key, attempt: active.attempt });
      stopActive();
      closeOutput();
      if (enabled) warmOutput();
      drain();
    }

    function warmOutput() {
      try {
        openOutput();
        for (const key of Object.keys(sources)) bufferFor(key).catch(() => {});
      } catch (_error) {
        // Retry through the regular playback recovery path on demand.
      }
    }

    function setEnabled(value) {
      if (enabled === Boolean(value) || destroyed) return;
      enabled = Boolean(value);
      if (enabled) warmOutput();
      else {
        stopAll();
        closeOutput();
      }
    }

    function destroy() {
      destroyed = true;
      stopAll();
      closeOutput();
      buffers.clear();
    }

    warmOutput();
    return { destroy, queueSound, resetOutput, setEnabled, stopAll };
  }
  return createFeedbackAudioController;
});
