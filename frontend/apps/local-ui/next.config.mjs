import { writeFileSync } from 'node:fs';
import { env } from 'node:process';
/** @type {import('next').NextConfig} */
const config = {
  output: 'export',
  transpilePackages: ['@freezeci/ui', '@freezeci/contracts'],
  generateBuildId: async () => {
    const id = env.GITHUB_SHA;
    if (!id || !/^[a-f0-9]{40}$/.test(id)) throw new Error('Missing reviewed build revision');
    return id;
  },
  trailingSlash: true,
  images: { unoptimized: true },
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  devIndicators: false,
  // No browser source maps in the compatibility export.
  webpack(config, { isServer }) {
    if (!isServer) {
      config.devtool = false;
      config.plugins.push({
        apply(compiler) {
          compiler.hooks.thisCompilation.tap('ClientInventory', (compilation) => {
            compilation.hooks.afterOptimizeChunks.tap('ClientInventory', () => {
              const initial = new Set();
              const groups = new Set();
              const reachable = new Set();
              for (const name of ['main-app', 'app/page', 'app/pair/page']) {
                const entry = compilation.entrypoints.get(name);
                if (!entry) throw new Error('Missing application entry');
                groups.add(entry);
                for (const chunk of entry.chunks)
                  for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk))
                    initial.add(module);
              }
              for (const group of groups) {
                for (const child of group.getChildren()) groups.add(child);
                for (const chunk of group.chunks)
                  for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk))
                    reachable.add(module);
              }
              const files = [];
              for (const module of compilation.modules) {
                const path = module.resource?.split(/[?#]/, 1)[0];
                if (path?.startsWith('/'))
                  files.push([path, initial.has(module), reachable.has(module)]);
              }
              writeFileSync('.next/client.json', JSON.stringify(files), { flag: 'wx' });
            });
          });
        },
      });
      config.plugins.push({
        apply(compiler) {
          compiler.hooks.compilation.tap('FreezeCIClosure', (compilation) => {
            compilation.hooks.finishModules.tap('FreezeCIClosure', (modules) => {
              for (const module of modules) {
                const path = module.resource?.replaceAll('\\', '/');
                if (!path) continue;
                if (
                  /\/(tests|scripts\/m18|playwright\/live|tools\/schema|dev\/gallery)\//.test(
                    path,
                  ) ||
                  /\/node_modules\/(?:zod|axe-core|sharp|@img|lightningcss(?:-[a-z0-9-]+)?|caniuse-lite|fast-check|vitest|@playwright|msw|openapi-typescript|@testing-library)\//.test(
                    path,
                  ) ||
                  /\/packages\/(?:local|engine|runtime|core|config|sdk|storage-local|trust)\//.test(
                    path,
                  )
                )
                  throw new Error('Unexpected client payload');
              }
            });
          });
        },
      });
    }
    return config;
  },
};
export default config;
