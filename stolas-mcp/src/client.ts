import { createHash, randomBytes } from 'node:crypto'
import { constants, openAsBlob } from 'node:fs'
import { lstat, open as openFile, realpath, unlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

import openBrowser from 'open'
import { z } from 'zod'
import type { DeviceStore } from './device.js'

export type Options = {
  origin: string
  drama?: boolean
  input?: string
  output?: string
}

const tokenSchema = z.object({
  accessToken: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.iso.datetime({ offset: true }),
  refreshToken: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  connectionId: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  grantExpiresAt: z.iso.datetime({ offset: true }).optional(),
  duration: z.enum(['1h', '1d', '7d', '30d', '90d', 'trusted']).optional(),
})
type Grant = z.infer<typeof tokenSchema>
const deviceSchema = tokenSchema.required().refine((g) => g.duration !== '1h')
const mediaTypes: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
}

export class PublicError extends Error {}

// The process owner selects directories, never the model. Only flat media
// filenames are accepted; no URLs, dotfiles, device names, scripts or ADS.
async function mediaFile(root: string | undefined, filename: string) {
  const ext = filename.split('.').at(-1)?.toLowerCase() ?? ''
  if (
    !root ||
    !isAbsolute(root) ||
    !/^[\p{L}\p{N}_ -]{1,120}\.[a-z0-9]{2,5}$/iu.test(filename) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\s*\./i.test(filename) ||
    !Object.hasOwn(mediaTypes, ext)
  ) {
    throw new PublicError('Use a plain media filename in the configured directory.')
  }
  return { path: join(await realpath(root), filename), mime: mediaTypes[ext] }
}

export class Stolas {
  readonly origin: string
  #pending?: Server
  #grant?: Grant
  #open?: () => Promise<DeviceStore | undefined>
  #store?: Promise<DeviceStore | undefined>
  #error?: string

  constructor(
    readonly options: Options,
    private readonly launch: (url: string) => Promise<unknown> = openBrowser,
    private readonly send: typeof fetch = fetch,
  ) {
    const url = new URL(options.origin)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.href !== url.origin + '/'
    ) {
      throw new PublicError('Expected an HTTPS Canvas origin without credentials or a path.')
    }
    this.origin = url.origin
  }

  useStore(open: () => Promise<DeviceStore | undefined>) {
    this.#open = open
  }

  private storage() {
    return (this.#store ??= this.#open?.())
  }

  private async disconnect(grant: Grant) {
    const response = await this.send(this.origin + '/api/local-mcp/token', {
      method: 'DELETE',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Bearer ${grant.refreshToken ?? grant.accessToken}`,
        'X-Stolas-Token-Type': grant.refreshToken ? 'refresh' : 'access',
      },
    }).catch(() => null)
    if (!response?.ok)
      throw new PublicError(`Disconnected locally. Revoke access at ${this.origin}/mcp/connect`)
  }

  private async current() {
    if (this.#pending) return undefined
    if (this.#grant && !this.#grant.refreshToken) {
      if (Date.parse(this.#grant.expiresAt) <= Date.now()) this.#grant = undefined
      return this.#grant
    }
    const store = await this.storage()
    if (!store) return undefined
    return store.locked(async () => {
      const raw = await store.getPassword()
      if (!raw) {
        this.#grant = undefined
        return undefined
      }
      const grant = deviceSchema.parse(JSON.parse(raw))
      if (this.#grant && this.#grant.connectionId !== grant.connectionId) {
        throw new PublicError('Device authorization changed. Restart the agent before continuing.')
      }
      if (Date.parse(grant.grantExpiresAt) <= Date.now()) {
        await store.deleteCredential()
        this.#grant = undefined
        return undefined
      }
      const until = Date.parse(grant.expiresAt)
      if (
        until > Date.now() + 30_000 ||
        (until > Date.now() && until === Date.parse(grant.grantExpiresAt))
      ) {
        this.#grant = grant
        return grant
      }
      const response = await this.send(this.origin + '/api/local-mcp/refresh', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: grant.refreshToken }),
      })
      if (response.status === 401) {
        await store.deleteCredential()
        this.#grant = undefined
        return undefined
      }
      if (!response.ok) throw new PublicError('Could not renew Stolas access. Try again later.')
      const next = deviceSchema.parse(await this.unwrap(response))
      if (next.connectionId !== grant.connectionId || next.refreshToken === grant.refreshToken)
        throw new PublicError('Invalid renewal response.')
      try {
        await store.setPassword(JSON.stringify(next))
      } catch {
        await this.disconnect(next)
        throw new PublicError(
          'Could not save the renewed device credential. Run stolas_login again.',
        )
      }
      this.#grant = next
      return next
    })
  }

  async status() {
    const grant = await this.current()
    return {
      status: grant ? 'connected' : this.#pending ? 'pending' : 'disconnected',
      expiresAt: grant?.grantExpiresAt ?? grant?.expiresAt,
      duration: grant?.duration,
      connectionId: grant?.connectionId,
      persistent: !!grant?.refreshToken,
      error: this.#error,
      manage: this.origin + '/mcp/connect',
    }
  }

  async login() {
    const stateBefore = await this.status()
    if (stateBefore.status !== 'disconnected') return stateBefore
    const store = await this.storage()
    if (this.#pending) return this.status()
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    this.#error = undefined
    let port = 0
    let exchanging = false
    const listener = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
      const query = new URLSearchParams(req.url?.split('?')[1])
      const code = query.get('code') ?? ''
      const flow = query.get('flow') ?? ''
      if (
        req.method !== 'GET' ||
        req.headers.host !== `127.0.0.1:${port}` ||
        !req.url?.startsWith('/callback?') ||
        query.get('state') !== state ||
        query.size !== 3 ||
        !/^[a-f0-9]{32}$/.test(flow) ||
        exchanging ||
        this.#pending !== listener ||
        (!/^[a-f0-9]{64}$/.test(code) && query.get('error') !== 'access_denied')
      ) {
        res.writeHead(400).end('Invalid Stolas callback.')
        return
      }
      exchanging = true
      // Only the original HTTPS Canvas origin can route us back to the
      // dashboard. Never forward a code, a token, state or a return URL.
      const result = this.origin + '/api/local-mcp/portal/return'
      try {
        if (query.has('error')) {
          this.#error = 'Authorization cancelled. Run stolas_login again.'
          res.writeHead(303, { Location: `${result}?flow=${flow}` }).end()
          return
        }
        const response = await this.send(this.origin + '/api/local-mcp/token', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, verifier, port }),
        })
        const grant = tokenSchema.parse(await this.unwrap(response))
        try {
          if (this.#pending !== listener) throw new PublicError('Authorization expired.')
          if (grant.refreshToken) {
            if (!store) throw new PublicError('Secure device storage is unavailable.')
            const device = deviceSchema.parse(grant)
            await store.locked(async () => {
              if ((await store.getPassword()) || this.#pending !== listener)
                throw new PublicError('Another connection is active.')
              await store.setPassword(JSON.stringify(device))
              if (this.#pending !== listener) {
                await store.deleteCredential()
                throw new PublicError('Authorization cancelled.')
              }
            })
          }
        } catch (error) {
          await this.disconnect(grant)
          throw error
        }
        this.#grant = grant
        res.writeHead(303, { Location: `${result}?flow=${flow}` }).end()
      } catch {
        if (this.#pending === listener)
          this.#error = 'Authorization failed or cancelled. Run stolas_login again.'
        res.writeHead(303, { Location: result }).end()
      } finally {
        if (this.#pending === listener) this.#pending = undefined
        listener.close()
      }
    })
    this.#pending = listener
    const timeout = setTimeout(() => {
      if (this.#pending !== listener) return
      this.#error = 'Login timed out.'
      this.#pending = undefined
      listener.close()
    }, 300_000).unref()
    listener.once('close', () => clearTimeout(timeout))
    try {
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject)
        listener.listen(0, '127.0.0.1', resolve)
      })
      const address = listener.address()
      if (!address || typeof address === 'string') throw new Error()
      port = address.port
      const next = new URL('/mcp/connect', this.origin)
      next.search = new URLSearchParams({
        ...(store ? { renew: '1' } : {}),
        return: '1',
        port: String(port),
        state,
        challenge,
        drama: this.options.drama ? '1' : '0',
      }).toString()
      const login = new URL('/api/auth/stolas/start', this.origin)
      login.searchParams.set('next', next.pathname + next.search)
      await this.launch(login.href)
      return this.status()
    } catch {
      this.#pending = undefined
      listener.close()
      throw new PublicError(
        'Could not open the local browser. Run the MCP server on your own desktop.',
      )
    }
  }

  async close() {
    this.#pending?.close()
    this.#pending = undefined
    if (this.#grant && !this.#grant.refreshToken) await this.disconnect(this.#grant)
    this.#grant = undefined
  }

  async logout() {
    this.#pending?.close()
    this.#pending = undefined
    this.#error = undefined
    let grant = this.#grant
    this.#grant = undefined
    const store = await this.storage()
    if (store && (!grant || grant.refreshToken)) {
      await store.locked(async () => {
        const raw = await store.getPassword()
        if (!raw) return
        const saved = deviceSchema.parse(JSON.parse(raw))
        if (grant && grant.connectionId !== saved.connectionId)
          throw new PublicError('Device changed. Restart the agent.')
        grant = saved
        await store.deleteCredential()
      })
    }
    if (grant) await this.disconnect(grant)
    return { status: 'disconnected', manage: this.origin + '/mcp/connect' }
  }

  private async request(path: string, body?: unknown) {
    const grant = await this.current()
    if (!grant) throw new PublicError('Run stolas_login and approve access in your browser first.')
    const headers = new Headers({
      Authorization: `Bearer ${grant.accessToken}`,
    })
    if (body !== undefined && !(body instanceof FormData))
      headers.set('Content-Type', 'application/json')
    const response = await this.send(this.origin + '/api/local-mcp/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
      body: body instanceof FormData ? body : JSON.stringify(body),
    })
    // Never replay a request (especially a paid POST) after an auth error.
    if (response.status === 401) {
      if (this.#grant?.accessToken === grant.accessToken) this.#grant = undefined
      const store = await this.storage()
      if (grant.refreshToken && store)
        await store.locked(async () => {
          const raw = await store.getPassword()
          if (raw && deviceSchema.parse(JSON.parse(raw)).accessToken === grant.accessToken)
            await store.deleteCredential()
        })
    }
    return response
  }

  private async unwrap(response: Response): Promise<unknown> {
    const result = (await response.json()) as {
      code: number
      msg?: string
      data?: unknown
    }
    if (!response.ok || result.code !== 0) {
      if (response.status === 401) throw new PublicError('Session expired. Run stolas_login again.')
      throw new PublicError(
        `Stolas ${response.status}: ${result.msg?.slice(0, 400) || 'Request failed'}`,
      )
    }
    return result.data
  }

  async api(path: string, body?: unknown) {
    return this.unwrap(await this.request(path, body))
  }

  async exportCanvas(canvasId: string, format: 'canvas' | 'workflow', filename?: string) {
    const doc = z
      .object({
        id: z.string(),
        title: z.string(),
        revision: z.number(),
        nodes: z.array(z.record(z.string(), z.unknown())),
        connections: z.array(z.unknown()),
      })
      .parse(await this.api(`canvases/${canvasId}`))
    if (format === 'workflow') {
      for (const n of doc.nodes) {
        delete n.resourceId
        delete n.status
        delete n.taskId
      }
    }
    const result = { format: `stolas-${format}`, version: 1, ...doc }
    if (filename === undefined) return result
    const root = this.options.output
    if (
      !root ||
      !isAbsolute(root) ||
      !/^[\p{L}\p{N}_ -]{1,120}\.json$/u.test(filename) ||
      /^(con|prn|aux|nul|com\d|lpt\d)\s*\./i.test(filename)
    )
      throw new PublicError('Enable local media and supply a plain .json filename.')
    const path = join(await realpath(root), filename)
    const file = await openFile(path, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(result, null, 2))
    } finally {
      await file.close()
    }
    return { filename, revision: doc.revision, format: result.format }
  }

  async upload(filename: string) {
    const { path, mime } = await mediaFile(this.options.input, filename)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024 ** 2)
      throw new PublicError('Select a regular media file up to 512 MiB.')
    const form = new FormData()
    form.set('file', await openAsBlob(path, { type: mime }), filename)
    form.set('kind', mime.split('/')[0])
    return this.api('resources', form)
  }

  async download(id: string, filename: string) {
    const { path, mime } = await mediaFile(this.options.output, filename)
    const response = await this.request(`resources/${id}/file`)
    if (!response.ok) return this.unwrap(response)
    if (!response.body || response.headers.get('Content-Type')?.split(';')[0] !== mime) {
      await response.body?.cancel()
      throw new PublicError('The media type does not match the filename extension.')
    }
    const file = await openFile(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    ).catch(async () => {
      await response.body?.cancel()
      throw new PublicError('Cannot create the output file. Existing files are never overwritten.')
    })
    try {
      await pipeline(response.body, file.createWriteStream())
    } catch (error) {
      await file.close()
      await unlink(path)
      throw error
    }
    return { path, resourceId: id }
  }
}
