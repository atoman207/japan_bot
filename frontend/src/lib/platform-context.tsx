'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { type PlatformId, PLATFORMS, getPlatform } from './platforms';

interface PlatformContextValue {
  platformId: PlatformId;
  setPlatformId: (id: PlatformId) => void;
}

const PlatformContext = createContext<PlatformContextValue>({
  platformId: 'crowdworks',
  setPlatformId: () => {},
});

export function PlatformProvider({ children }: { children: ReactNode }) {
  const [platformId, setPlatformId] = useState<PlatformId>('crowdworks');
  return (
    <PlatformContext.Provider value={{ platformId, setPlatformId }}>
      {children}
    </PlatformContext.Provider>
  );
}

export function usePlatform() {
  const { platformId, setPlatformId } = useContext(PlatformContext);
  const platform = getPlatform(platformId);
  return { platformId, setPlatformId, platform };
}
