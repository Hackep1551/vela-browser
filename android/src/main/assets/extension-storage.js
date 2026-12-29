// One permission-scoped port per isolated world or offline extension panel.
(function (api, port) {
  if (!port) return;
  const pending = new Map();
  const listeners = new Set();
  let counter = 0;
  function request(action, ...args) {
    return new Promise((resolve, reject) => {
      const call = String(++counter);
      const timer = setTimeout(() => {
        pending.delete(call);
        reject(new Error('Extension storage unavailable'));
      }, 8000);
      pending.set(call, { resolve, reject, timer });
      try {
        const wire = JSON.stringify([call, action, ...args]);
        if (wire.length > 1024 * 1024) throw new Error('Storage quota exceeded');
        port.postMessage(wire);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(call);
        reject(error);
      }
    });
  }
  port.onmessage = (event) => {
    const [call, type, ...values] = JSON.parse(event.data);
    if (type === 'change') {
      const changes = Object.create(null);
      for (let i = 0; i < values.length; i += 3) {
        const entry = {};
        if (values[i + 1] != null) entry.oldValue = JSON.parse(values[i + 1]);
        if (values[i + 2] != null) entry.newValue = JSON.parse(values[i + 2]);
        changes[values[i]] = entry;
      }
      for (const fn of listeners) queueMicrotask(() => fn(changes, 'local'));
      return;
    }
    const task = pending.get(call);
    if (!task) return;
    clearTimeout(task.timer);
    pending.delete(call);
    if (type === 'ok') task.resolve(values);
    else task.reject(new Error('Invalid request or storage quota exceeded'));
  };
  function result(cb, action) {
    const promise = Promise.resolve().then(action);
    if (typeof cb !== 'function') return promise;
    promise.then(cb, (error) => {
      api.runtime.lastError = { message: error.message };
      try {
        cb();
      } finally {
        delete api.runtime.lastError;
      }
    });
  }
  const onChanged = {
    addListener(fn) {
      if (!listeners.size) request('listen').catch(() => {});
      listeners.add(fn);
    },
    removeListener: (fn) => listeners.delete(fn),
    hasListener: (fn) => listeners.has(fn),
    hasListeners: () => listeners.size > 0,
  };
  async function read(keys) {
    const data = await request('get');
    const values = Object.create(null);
    for (let i = 0; i < data.length; i += 2) values[data[i]] = JSON.parse(data[i + 1]);
    if (keys == null) return values;
    const defaults = typeof keys === 'object' && !Array.isArray(keys);
    const out = Object.create(null);
    for (const name of defaults ? Object.keys(keys) : [].concat(keys)) {
      if (Object.prototype.hasOwnProperty.call(values, name)) out[name] = values[name];
      else if (defaults) out[name] = keys[name];
    }
    return out;
  }
  const local = {
    QUOTA_BYTES: 512 * 1024,
    get(keys, cb) {
      if (typeof keys === 'function') {
        cb = keys;
        keys = null;
      }
      return result(cb, () => read(keys));
    },
    set(items, cb) {
      return result(cb, async () => {
        const args = [];
        for (const [key, value] of Object.entries(items)) args.push(key, JSON.stringify(value) ?? 'null');
        await request('set', ...args);
      });
    },
    remove(keys, cb) {
      return result(cb, async () => {
        await request('remove', ...[].concat(keys));
      });
    },
    clear(cb) {
      return result(cb, async () => {
        await request('clear');
      });
    },
    getKeys(cb) {
      return result(cb, async () => Object.keys(await read()));
    },
    getBytesInUse(keys, cb) {
      if (typeof keys === 'function') {
        cb = keys;
        keys = null;
      }
      return result(cb, async () =>
        Object.entries(await read(keys)).reduce(
          (sum, [k, v]) => sum + new TextEncoder().encode(k + JSON.stringify(v)).length,
          0
        )
      );
    },
    onChanged,
  };
  api.storage = { local, onChanged };
});
