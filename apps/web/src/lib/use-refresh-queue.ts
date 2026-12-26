'use client';

import { useMemo } from 'react';
import { createRefreshQueue } from './refresh-queue';

export function useRefreshQueue(work: () => Promise<void>) {
  return useMemo(() => createRefreshQueue(work), [work]);
}
