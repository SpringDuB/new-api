import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  defineConfig,
  loadEnv,
  logger,
  type RsbuildConfig,
} from '@rsbuild/core'
import { pluginReact } from '@rsbuild/plugin-react'
import { pluginTailwindcss } from '@rsbuild/plugin-tailwindcss'
import { tanstackRouter } from '@tanstack/router-plugin/rspack'
import { z } from 'zod'

import studio from '../stolas-mcp/package.json'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Never offer `npx --yes` for an unclaimed name or a lookalike release. Pin
// the integrity from npm pack --json, not the separately bundled site archive.
async function verifiedStudioVersion() {
  const integrity =
    'sha512-kQ28VQXxzGWWJgqzegt5PjmqjpVshySU8qLfQwL4DAEngSpewlodY2IspMoT3gxEYLQ/24ZsJgdWNmDbyPjZUQ=='
  try {
    const response = await fetch(
      `https://registry.npmjs.org/${studio.name}/${studio.version}`,
      { redirect: 'error', signal: AbortSignal.timeout(3000) }
    )
    if (response.ok) {
      const release = z.object({
        name: z.literal(studio.name),
        version: z.literal(studio.version),
        dist: z.object({ integrity: z.literal(integrity) }),
      })
      if (release.safeParse(await response.json()).success) {
        return studio.version
      }
    }
  } catch {
    // Offline builds still ship a working copy of the bundled server.
  }
  logger.warn(
    'Stolas Studio MCP: npm release not verified; using site archive.'
  )
  return ''
}

export default defineConfig(async ({ envMode }) => {
  const env = loadEnv({ mode: envMode, prefixes: ['VITE_'] })
  const serverUrl =
    process.env.VITE_REACT_APP_SERVER_URL ||
    env.rawPublicVars.VITE_REACT_APP_SERVER_URL ||
    'http://localhost:3000'

  const isProd = envMode === 'production'
  const devProxy = Object.fromEntries(
    (['/api', '/v1', '/mj', '/pg'] as const).map((key) => [
      key,
      { target: serverUrl, changeOrigin: true },
    ])
  ) as Record<string, { target: string; changeOrigin: boolean }>

  return {
    plugins: [pluginReact(), pluginTailwindcss({ optimize: false })],
    // Rsbuild 2: replaces deprecated `performance.chunkSplit` (RSPack 2 aligned)
    splitChunks: {
      preset: 'default',
      cacheGroups: {
        'vendor-react': {
          test: /node_modules[\\/](react|react-dom)[\\/]/,
          name: 'vendor-react',
          chunks: 'all',
          priority: 0,
          enforce: true,
        },
        'vendor-ui-primitives': {
          test: /node_modules[\\/](@base-ui|@radix-ui)[\\/]/,
          name: 'vendor-ui-primitives',
          chunks: 'all',
          priority: 0,
          enforce: true,
        },
        'vendor-tanstack': {
          test: /node_modules[\\/]@tanstack[\\/]/,
          name: 'vendor-tanstack',
          chunks: 'all',
          priority: 0,
          enforce: true,
        },
      },
    },
    source: {
      define: {
        'import.meta.env.STOLAS_MCP_NPM_VERSION': JSON.stringify(
          await verifiedStudioVersion()
        ),
      },
      entry: {
        index: './src/main.tsx',
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    html: {
      template: './index.html',
      favicon: './public/stolas/favicon.ico',
    },
    server: {
      host: '0.0.0.0',
      strictPort: false,
      proxy: devProxy,
    },
    output: {
      // Production optimizations
      minify: isProd,
      target: 'web',
      distPath: {
        root: 'dist',
      },
      // Rely on Rsbuild default legalComments ("linked" → per-chunk *.LICENSE.txt) in all modes.
      // Do not set "none" in production: that strips minifier-preserved third-party notices and
      // extracted license files, which some distributions require for open-source compliance.
    },
    performance: {
      // Remove console in production
      removeConsole: isProd ? ['log'] : false,
      buildCache: false,
    },
    tools: {
      rspack: {
        plugins: [
          tanstackRouter({
            target: 'react',
            // Dev: avoid per-route async chunks (reduces white flash on navigation + faster HMR feedback).
            // Prod: keep route-based code splitting.
            autoCodeSplitting: isProd,
          }),
        ],
      },
    },
  } satisfies RsbuildConfig
})
