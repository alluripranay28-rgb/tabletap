'use client';

import { useEffect, useMemo } from 'react';
import { createRefreshQueue } from './refresh-queue';

export function useRefreshQueue(read: () => Promise<void>) {
  const queue = useMemo(() => createRefreshQueue(read), [read]);
  useEffect(() => () => queue.cancelPending(), [queue]);
  return queue;
}
