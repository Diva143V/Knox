import { describe, expect, it, vi } from 'vitest';
import { createLifecycleHandler } from '../resolvers/triggerHandler.js';
import { InMemoryStorageAdapter } from './fakes.js';

describe('triggerHandler lifecycle', () => {
  it('runs storage migrations on app install and upgrade events', async () => {
    const storage = new InMemoryStorageAdapter();
    const ensureReady = vi.spyOn(storage, 'ensureReady');

    const onAppLifecycle = createLifecycleHandler(storage);
    await onAppLifecycle({ eventType: 'avi:forge:installed:app' });
    await onAppLifecycle({ eventType: 'avi:forge:upgraded:app' });

    expect(ensureReady).toHaveBeenCalledTimes(2);
  });
});