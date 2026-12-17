// Build the same disposable Next.js workspace for style checks and visual review.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const read = (path: string) => readFileSync(path, 'utf8');
const app = 'frontend/apps/local-ui';

export function stage(trial: string, animate: string, gallery: boolean, candidates?: string) {
  const dst = join(trial, app);
  mkdirSync(dst, { recursive: true });
  const inputs = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json', 'tsconfig.base.json'];
  const ui = join(trial, 'frontend');
  for (const name of inputs) cpSync(join('frontend', name), join(ui, name));
  mkdirSync(join(ui, 'packages'));
  for (const name of ['ui', 'contracts'])
    symlinkSync(resolve('frontend/packages', name), join(ui, 'packages', name), 'dir');
  mkdirSync(join(trial, 'node_modules'));
  symlinkSync(animate, join(trial, 'node_modules/tw-animate-css'), 'dir');
  symlinkSync(resolve(app, 'node_modules'), join(dst, 'node_modules'), 'dir');
  for (const name of ['tsconfig.json', 'postcss.config.mjs', 'package.json'])
    cpSync(join(app, name), join(dst, name));
  const config = read(join(app, 'next.config.mjs'));
  assert(config.includes("output: 'export',"));
  // The gallery has just one page. Keep the same release ID, module guards and CSS ordering.
  const routes = "['main-app', 'app/page', 'app/pair/page']";
  assert(config.includes(routes));
  writeFileSync(
    join(dst, 'next.config.mjs'),
    gallery ? config.replace(routes, "['main-app','app/page']") : config,
  );
  if (gallery) {
    mkdirSync(join(dst, 'app'));
    cpSync(join(app, 'app/layout.tsx'), join(dst, 'app/layout.tsx'));
    cpSync(join(app, 'dev/gallery/page.tsx'), join(dst, 'app/page.tsx'));
    mkdirSync(join(dst, 'src'));
  } else {
    for (const name of ['app', 'src'])
      cpSync(join(app, name), join(dst, name), { recursive: true });
  }
  const shell =
    read(join(app, 'app/shell.css')) +
    (gallery ? '\n' + read(join(app, 'dev/gallery/gallery.css')) : '');
  const full = "@import 'tailwindcss' source(none);\n@import '@heroui/styles';";
  assert(shell.startsWith(full + "\n@source '../src';"));
  writeFileSync(join(dst, 'app/shell.css'), candidates ? shell.replace(full, candidates) : shell);
}
