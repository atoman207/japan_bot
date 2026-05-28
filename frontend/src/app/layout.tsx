import './globals.css';
import type { Metadata } from 'next';
import { LayoutShell } from '@/components/layout-shell';

export const metadata: Metadata = {
  title: 'CW Auto System',
  description: 'Automate. Propose. Connect. — Multi-platform task monitor + proposal generator',
  icons: { icon: '/logo.png' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <LayoutShell>{children}</LayoutShell>
      </body>
    </html>
  );
}
