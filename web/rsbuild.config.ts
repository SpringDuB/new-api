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

// Keep one known release as the publisher reference, independent of the
// bundled version. Only a literal tag, never registry input, reaches the shell.
async function verifiedStudioTag(): Promise<'latest' | ''> {
  const registry = `https://registry.npmjs.org/${studio.name}`
  const referenceIntegrity =
    'sha512-cyWGqs/xbQ8C4IHCbgvI6YDT3wIWi5UzdlNkhiR8ZhrmuhcCOU1XdZLTouO7fTvkFaqWK5sJWeva+Z1z6AilHw=='
  try {
    const response = await fetch(registry, {
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (response.ok) {
      const metadata = z
        .object({
          name: z.literal(studio.name),
          'dist-tags': z.object({
            latest: z.string().regex(/^\d+\.\d+\.\d+$/),
          }),
          versions: z.record(z.string(), z.unknown()),
        })
        .parse(await response.json())
      const latest = metadata['dist-tags'].latest
      const release = z.object({
        name: z.literal(studio.name),
        version: z.string(),
        _npmUser: z.object({ name: z.string().min(1) }),
        dist: z.object({
          integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/),
          tarball: z.string(),
        }),
      })
      const reference = release.parse(metadata.versions['0.4.0'])
      const current = release.parse(metadata.versions[latest])
      if (
        reference.dist.integrity === referenceIntegrity &&
        current._npmUser.name === reference._npmUser.name &&
        current.version === latest &&
        current.dist.tarball === `${registry}/-/${studio.name}-${latest}.tgz`
      ) {
        return 'latest'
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
        'import.meta.env.STOLAS_MCP_NPM_TAG': JSON.stringify(
          await verifiedStudioTag()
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
