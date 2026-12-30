// One permission-scoped port per isolated world or offline extension panel.
(function (api, port) {
  if (!port) return;
  const pending = new Map();
  const listeners = { all: new Set(), local: new Set(), sync: new Set() };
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
    if (type === 'change' || type === 'sync.change') {
      const area = type === 'change' ? 'local' : 'sync';
      const changes = Object.create(null);
      for (let i = 0; i < values.length; i += 3) {
        const entry = {};
        if (values[i + 1] != null) entry.oldValue = JSON.parse(values[i + 1]);
        if (values[i + 2] != null) entry.newValue = JSON.parse(values[i + 2]);
        changes[values[i]] = entry;
      }
      for (const fn of listeners.all) queueMicrotask(() => fn(changes, area));
      for (const fn of listeners[area]) queueMicrotask(() => fn(changes));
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
  function events(set) {
    return {
      addListener(fn) {
        if (!Object.values(listeners).some((group) => group.size)) request('listen').catch(() => {});
        set.add(fn);
      },
      removeListener: (fn) => set.delete(fn),
      hasListener: (fn) => set.has(fn),
      hasListeners: () => set.size > 0,
    };
  }
  // Vela has no Chrome account sync. Keep sync settings on this device in
  // a separate area, as in Chrome when syncing is disabled.
  function makeArea(name) {
    const sync = name === 'sync';
    const send = (action, ...args) => request(sync ? 'sync.' + action : action, ...args);
    async function read(keys) {
      const data = await send('get');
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
    return {
      QUOTA_BYTES: sync ? 102400 : 512 * 1024,
      ...(sync ? { QUOTA_BYTES_PER_ITEM: 8192, MAX_ITEMS: 512 } : {}),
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
          await send('set', ...args);
        });
      },
      remove(keys, cb) {
        return result(cb, async () => {
          await send('remove', ...[].concat(keys));
        });
      },
      clear(cb) {
        return result(cb, async () => {
          await send('clear');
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
      onChanged: events(listeners[name]),
    };
  }
  api.storage = { local: makeArea('local'), sync: makeArea('sync'), onChanged: events(listeners.all) };
});
