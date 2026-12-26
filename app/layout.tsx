import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = { title: 'Twiggy Genie', description: 'Order food by chatting. Safe for your diet and allergies.' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#14342b' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
