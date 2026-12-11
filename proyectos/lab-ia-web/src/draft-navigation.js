export function hasDraft(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// In-memory, single pending intention. No persistence and no transport.
export function createDraftNavigation() {
  let snapshot = Object.freeze({ phase: 'idle', failed: false });
  let pending = null;
  let generation = 0;
  const listeners = new Set();
  const publish = (phase, failed = false) => {
    snapshot = Object.freeze({ phase, failed });
    listeners.forEach(listener => listener());
  };
  async function run(action) {
    const token = ++generation;
    const isCurrent = () => token === generation;
    publish('running');
    try {
      await action(isCurrent);
      if (isCurrent()) publish('idle');
    } catch {
      if (isCurrent()) publish('idle', true);
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    request(action, { draft = '', busy = false, requiresConfirmation = false } = {}) {
      if (busy || snapshot.phase !== 'idle') return false;
      if (hasDraft(draft) || requiresConfirmation) {
        pending = action;
        publish('confirming');
      } else void run(action);
      return true;
    },
    confirm({ busy = false } = {}) {
      if (busy || snapshot.phase !== 'confirming' || !pending) return false;
      const action = pending;
      pending = null;
      void run(action);
      return true;
    },
    cancel() {
      if (snapshot.phase !== 'confirming') return false;
      pending = null;
      publish('idle');
      return true;
    },
    invalidate() {
      generation++;
      pending = null;
      publish('idle');
    },
  };
}
