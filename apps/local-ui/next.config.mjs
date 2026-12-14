/** @type {import('next').NextConfig} */
const config = {
  output: 'export',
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
          compiler.hooks.compilation.tap('FreezeCIClosure', (compilation) => {
            compilation.hooks.finishModules.tap('FreezeCIClosure', (modules) => {
              for (const module of modules) {
                const path = module.resource?.replaceAll('\\', '/');
                if (!path) continue;
                if (
                  /\/(tests|scripts\/m18|playwright\/live|tools\/schema)\//.test(path) ||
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
