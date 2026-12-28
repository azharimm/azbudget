import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const rootDir = path.dirname(fileURLToPath(import.meta.url))
const isBunRuntime = Boolean(process.versions.bun)

export default defineConfig(({ command }) => {
  const bunDevOnly = isBunRuntime && command !== 'build'
  return {
    server: {
      port: 3000,
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
        // Under Bun dev, `#azbudget-dev-env` maps to the local SQLite D1 adapter.
        // Everywhere else (Cloudflare build, preview, tests) it maps to the stub.
        '#azbudget-dev-env': path.resolve(
          rootDir,
          bunDevOnly ? 'src/server/dev-env.bun.ts' : 'src/server/dev-env.stub.ts',
        ),
      },
    },
    plugins: [
      // `@cloudflare/vite-plugin` builds the deployable Worker and wrangler.json.
      // Under Bun, `vite dev` serves TanStack Start SSR directly because Miniflare's
      // undici dev transport is ignored by Bun's fetch (oven-sh/bun#39247).
      ...(command === 'build' || !isBunRuntime ? [cloudflare({ viteEnvironment: { name: 'ssr' } })] : []),
      tanstackStart({
        router: {
          routesDirectory: 'routes',
          generatedRouteTree: 'routeTree.gen.ts',
        },
      }),
      viteReact(),
    ],
  }
})
