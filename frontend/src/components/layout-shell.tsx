'use client';

import { PlatformProvider } from '@/lib/platform-context';
import { PlatformSidebar } from '@/components/platform-sidebar';
import { Header } from '@/components/header';
import { SetupBanner } from '@/components/setup-banner';

export function LayoutShell({ children }: { children: React.ReactNode }) {
  return (
    <PlatformProvider>
      <div className="flex h-screen overflow-hidden">
        <PlatformSidebar />
        <div className="flex flex-1 flex-col overflow-hidden">
          <Header />
          <SetupBanner />
          <div className="flex-1 overflow-y-auto">
            {children}
          </div>
        </div>
      </div>
    </PlatformProvider>
  );
}
