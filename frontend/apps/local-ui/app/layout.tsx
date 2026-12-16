import type { ReactNode } from 'react';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import './shell.css';

export const metadata = { title: 'Local interface check · FreezeCI' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={GeistSans.variable + ' ' + GeistMono.variable}>
      <head>
        {/* Supply React Aria's pressable rule at export, covered by the HTML style hash. */}
        <style id="react-aria-pressable-style">
          {'@layer { [data-react-aria-pressable] { touch-action: pan-x pan-y pinch-zoom; } }'}
        </style>
      </head>
      <body>{children}</body>
    </html>
  );
}
