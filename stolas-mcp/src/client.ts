import { createHash, randomBytes } from 'node:crypto'
import { constants, openAsBlob } from 'node:fs'
import { lstat, open as openFile, realpath, unlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

import openBrowser from 'open'
import { z } from 'zod'

export type Options = {
  origin: string
  drama?: boolean
  input?: string
  output?: string
}

const tokenSchema = z.object({
  accessToken: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.iso.datetime({ offset: true }),
})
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
  #grant?: z.infer<typeof tokenSchema>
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

  status() {
    if (this.#grant && Date.parse(this.#grant.expiresAt) <= Date.now()) this.#grant = undefined
    return {
      status: this.#grant ? 'connected' : this.#pending ? 'pending' : 'disconnected',
      expiresAt: this.#grant?.expiresAt,
      error: this.#error,
      manage: this.origin + '/mcp/connect',
    }
  }

  async login() {
    if (this.status().status !== 'disconnected') return this.status()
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
      if (
        req.method !== 'GET' ||
        req.headers.host !== `127.0.0.1:${port}` ||
        !req.url?.startsWith('/callback?') ||
        query.get('state') !== state ||
        query.size !== 2 ||
        exchanging ||
        this.#pending !== listener ||
        (!/^[a-f0-9]{64}$/.test(code) && query.get('error') !== 'access_denied')
      ) {
        res.writeHead(400).end('Invalid Stolas callback.')
        return
      }
      exchanging = true
      try {
        if (query.has('error')) throw new PublicError('Authorization cancelled.')
        const response = await this.send(this.origin + '/api/local-mcp/token', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, verifier, port }),
        })
        const grant = tokenSchema.parse(await this.unwrap(response))
        if (this.#pending !== listener) throw new PublicError('Authorization expired.')
        this.#grant = grant
        res.end('Stolas Studio MCP 已连接。可以关闭此页，回到智能体继续创作。')
      } catch {
        if (this.#pending === listener)
          this.#error = 'Authorization failed or cancelled. Run stolas_login again.'
        res.writeHead(400).end('Stolas Studio MCP 未授权，请返回智能体重试。')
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

  async logout() {
    this.#pending?.close()
    this.#pending = undefined
    this.#error = undefined
    const grant = this.#grant
    this.#grant = undefined
    if (grant) {
      const response = await this.send(this.origin + '/api/local-mcp/token', {
        method: 'DELETE',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${grant.accessToken}` },
      }).catch(() => null)
      if (!response?.ok)
        throw new PublicError(`Disconnected locally. Revoke access at ${this.origin}/mcp/connect`)
    }
    return this.status()
  }

  private async request(path: string, body?: unknown) {
    this.status()
    const grant = this.#grant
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
    if (response.status === 401 && this.#grant === grant) this.#grant = undefined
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
