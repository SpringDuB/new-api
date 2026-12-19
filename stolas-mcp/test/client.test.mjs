import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { Stolas } from '../dist/client.js'
import { createServer } from '../dist/tools.js'

const origin = 'https://canvas.example.com'
const ok = (data) => Response.json({ code: 0, data })
const token = 'c'.repeat(64)

test('install-skills backs up whole directories outside discovery and refreshes only selected skills', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'stolas-user-'))
  t.after(() => rm(home, { recursive: true }))
  const install = (...args) =>
    execFileSync(process.execPath, ['dist/cli.js', 'install-skills', ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: 'pipe',
    })
  assert.throws(() => install('--client', '../other'))
  assert.deepEqual(await readdir(home), [])
  const codex = join(home, '.agents', 'skills')
  const claude = join(home, '.claude', 'skills')
  install('--client', 'codex')
  assert.deepEqual((await readdir(codex)).sort(), ['stolas-canvas', 'stolas-creation'])
  const skill = join(codex, 'stolas-canvas', 'SKILL.md')
  assert.match(await readFile(skill, 'utf8'), /canvas_read/)
  assert.match(
    await readFile(join(codex, 'stolas-creation', 'agents', 'openai.yaml'), 'utf8'),
    /\$stolas-creation/,
  )
  const backups = join(home, '.agents', 'stolas-skill-backups')
  assert.deepEqual(await readdir(join(home, '.agents')), ['skills'])
  await writeFile(skill, 'local edits')
  await writeFile(join(codex, 'stolas-canvas', 'agents', 'notes.txt'), 'custom file')
  const log = install('--client', 'codex', '--drama').toString()
  const first = await readdir(backups)
  assert.equal(first.length, 1)
  const saved = join(backups, first[0])
  assert.ok(log.includes(saved))
  assert.deepEqual((await readdir(saved)).sort(), ['stolas-canvas', 'stolas-creation'])
  assert.equal(await readFile(join(saved, 'stolas-canvas', 'SKILL.md'), 'utf8'), 'local edits')
  assert.equal(
    await readFile(join(saved, 'stolas-canvas', 'agents', 'notes.txt'), 'utf8'),
    'custom file',
  )
  assert.deepEqual(await readdir(join(codex, 'stolas-canvas', 'agents')), ['openai.yaml'])
  assert.match(await readFile(skill, 'utf8'), /canvas_run_workflow/)
  const drama = join(codex, 'stolas-drama', 'SKILL.md')
  assert.match(await readFile(drama, 'utf8'), /drama_start/)
  await writeFile(drama, 'leave this alone')
  await writeFile(skill, 'second revision')
  install('--client', 'codex')
  const next = (await readdir(backups)).filter((name) => name !== first[0])
  assert.equal(next.length, 1)
  assert.equal(
    await readFile(join(backups, next[0], 'stolas-canvas', 'SKILL.md'), 'utf8'),
    'second revision',
  )
  assert.equal(await readFile(join(saved, 'stolas-canvas', 'SKILL.md'), 'utf8'), 'local edits')
  assert.equal(await readFile(drama, 'utf8'), 'leave this alone')
  install('--client', 'claude', '--drama')
  assert.deepEqual((await readdir(claude)).sort(), [
    'stolas-canvas',
    'stolas-creation',
    'stolas-drama',
  ])
  const claudeDrama = join(claude, 'stolas-drama', 'SKILL.md')
  await writeFile(claudeDrama, 'custom drama')
  install('--client', 'claude', '--drama')
  assert.match(await readFile(claudeDrama, 'utf8'), /drama_start/)
  const claudeBackups = join(home, '.claude', 'stolas-skill-backups')
  const [backup] = await readdir(claudeBackups)
  assert.equal(
    await readFile(join(claudeBackups, backup, 'stolas-drama', 'SKILL.md'), 'utf8'),
    'custom drama',
  )
  assert.deepEqual(await readdir(join(claude, 'stolas-drama')), ['SKILL.md'])
})

test('install-skills refuses redirected targets and backups before replacing any existing skill', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'stolas-invalid-'))
  t.after(() => rm(home, { recursive: true }))
  const settings = join(home, '.agents')
  const root = join(settings, 'skills')
  const creation = join(root, 'stolas-creation')
  const canvas = join(root, 'stolas-canvas')
  const other = join(home, 'other')
  await mkdir(creation, { recursive: true })
  await mkdir(other)
  await writeFile(join(creation, 'SKILL.md'), 'preserve me')
  const install = () =>
    execFileSync(process.execPath, ['dist/cli.js', 'install-skills', '--client', 'codex'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: 'pipe',
    })
  await symlink(other, canvas, 'junction')
  assert.throws(install, /ordinary directory/)
  await rm(canvas)
  await symlink(other, join(settings, 'stolas-skill-backups'), 'junction')
  assert.throws(install, /ordinary directory/)
  assert.deepEqual(await readdir(other), [])
  assert.equal(await readFile(join(creation, 'SKILL.md'), 'utf8'), 'preserve me')
  assert.deepEqual(await readdir(root), ['stolas-creation'])
})

test('install-skills rolls back the full selection when replacing the second skill fails', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'stolas-rollback-'))
  t.after(() => rm(home, { recursive: true }))
  const env = { ...process.env, HOME: home, USERPROFILE: home }
  const skills = join(home, '.claude', 'skills')
  for (const name of ['stolas-creation', 'stolas-canvas']) {
    await mkdir(join(skills, name), { recursive: true })
    await writeFile(join(skills, name, 'SKILL.md'), `original ${name}`)
  }
  // Simulate a filesystem error after the old Canvas directory has been moved.
  const failSwap = `
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    import { basename, dirname } from 'node:path'
    const rename = fs.rename
    let failed = false
    fs.rename = async (from, to) => {
      if (!failed && basename(to) === 'stolas-canvas' && basename(dirname(to)) === 'skills') {
        failed = true
        throw new Error('test swap failure')
      }
      return rename(from, to)
    }
    syncBuiltinESMExports()
    const { installSkills } = await import('./dist/setup.js')
    await installSkills('claude', false)
  `
  assert.throws(
    () =>
      execFileSync(process.execPath, ['--input-type=module', '-e', failSwap], {
        env,
        stdio: 'pipe',
      }),
    /test swap failure/,
  )
  for (const name of ['stolas-creation', 'stolas-canvas']) {
    assert.equal(await readFile(join(skills, name, 'SKILL.md'), 'utf8'), `original ${name}`)
  }
  execFileSync(process.execPath, ['dist/cli.js', 'install-skills', '--client', 'claude'], { env })
  assert.match(await readFile(join(skills, 'stolas-canvas', 'SKILL.md'), 'utf8'), /canvas_read/)
})

test('local media is opt-in, creates dedicated folders and refuses redirected folders', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'stolas-media-'))
  t.after(() => rm(home, { recursive: true }))
  const env = { HOME: home, USERPROFILE: home }
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['dist/cli.js', '--local-media', '--drama'],
      env,
    }),
  )
  t.after(() => client.close())
  const { tools } = await client.listTools()
  for (const name of ['asset_upload', 'asset_download', 'drama_create'])
    assert.ok(tools.some((tool) => tool.name === name))
  assert.deepEqual((await readdir(join(home, 'Stolas'))).sort(), ['Input', 'Output'])
  assert.throws(() =>
    execFileSync(process.execPath, ['dist/cli.js', '--local-media', '--input-dir', home], {
      env: { ...process.env, ...env },
      stdio: 'pipe',
    }),
  )
  const redirected = await mkdtemp(join(tmpdir(), 'stolas-link-'))
  t.after(() => rm(redirected, { recursive: true }))
  await symlink(home, join(redirected, 'Stolas'), 'junction')
  assert.throws(() =>
    execFileSync(process.execPath, ['dist/cli.js', '--local-media'], {
      env: { ...process.env, HOME: redirected, USERPROFILE: redirected },
      stdio: 'pipe',
    }),
  )
  assert.deepEqual(await readdir(home), ['Stolas'])
  await symlink(join(home, 'Stolas'), join(home, '.agents'), 'junction')
  assert.throws(() =>
    execFileSync(process.execPath, ['dist/cli.js', 'install-skills', '--client', 'codex'], {
      env: { ...process.env, ...env },
      stdio: 'pipe',
    }),
  )
  assert.deepEqual((await readdir(join(home, 'Stolas'))).sort(), ['Input', 'Output'])
})

test('stdio client discovers base tools, with drama disabled and no unauthenticated operations', async (t) => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['dist/cli.js'],
    }),
  )
  t.after(() => client.close())
  assert.equal(client.getServerVersion().title, 'Stolas Studio MCP')
  assert.equal(client.getServerVersion().name, 'stolas')
  const { tools } = await client.listTools()
  assert.ok(tools.some((tool) => tool.name === 'canvas_selection'))
  assert.ok(!tools.some((tool) => /^(drama_|asset_(upload|download)$)/.test(tool.name)))
  for (const name of [
    'asset_list',
    'canvas_attach_resource',
    'canvas_delete_nodes',
    'canvas_delete_connections',
    'canvas_update_node',
    'canvas_get_node_config',
    'canvas_set_node_config',
    'canvas_run_node',
    'canvas_run_selection',
    'canvas_run_workflow',
    'canvas_retry_node',
    'canvas_auto_layout',
    'canvas_viewport',
    'canvas_select_nodes',
    'canvas_group',
    'canvas_screenshot',
    'canvas_history',
    'canvas_export',
  ])
    assert.ok(
      tools.some((tool) => tool.name === name),
      `missing ${name}`,
    )
  const result = await client.callTool({ name: 'canvas_list', arguments: {} })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /stolas_login/)
})

test('device restart and simultaneous agent windows share one rotation; explicit logout revokes the latest credential', async (t) => {
  let saved = null
  let lock = Promise.resolve()
  const store = {
    getPassword: async () => saved,
    setPassword: async (value) => {
      saved = value
    },
    deleteCredential: async () => {
      saved = null
      return true
    },
    locked: (fn) => {
      const next = lock.then(fn)
      lock = next.catch(() => {})
      return next
    },
  }
  const issued = {
    accessToken: token,
    refreshToken: 'd'.repeat(64),
    connectionId: 'e'.repeat(16),
    duration: '30d',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    grantExpiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
  }
  const renewed = { ...issued, accessToken: 'a'.repeat(64), refreshToken: 'b'.repeat(64) }
  let destination
  let refreshes = 0
  let revocations = 0
  let offline = true
  function agent() {
    const api = new Stolas(
      { origin },
      async (url) => {
        destination = new URL(new URL(url).searchParams.get('next'), origin)
      },
      async (url, opts) => {
        assert.equal(opts.redirect, 'error')
        const path = new URL(url).pathname
        if (opts.method === 'DELETE') {
          assert.equal(opts.headers.Authorization, `Bearer ${renewed.refreshToken}`)
          assert.equal(opts.headers['X-Stolas-Token-Type'], 'refresh')
          revocations++
          return ok({ revoked: true })
        }
        if (path.endsWith('/token')) return ok(issued)
        if (path.endsWith('/refresh')) {
          assert.equal(JSON.parse(opts.body).refreshToken, issued.refreshToken)
          if (offline) return new Response(null, { status: 503 })
          refreshes++
          return ok(renewed)
        }
        assert.equal(opts.headers.get('Authorization'), `Bearer ${renewed.accessToken}`)
        return ok({ wallet: { quota: 1250000 }, paidGeneration: true })
      },
    )
    api.useStore(async () => store)
    t.after(() => api.close())
    return api
  }
  const first = agent()
  await first.login()
  assert.equal(destination.searchParams.get('renew'), '1')
  assert.equal(destination.searchParams.get('return'), '1')
  const url = new URL(`http://127.0.0.1:${destination.searchParams.get('port')}/callback`)
  url.searchParams.set('code', 'a'.repeat(64))
  url.searchParams.set('state', destination.searchParams.get('state'))
  url.searchParams.set('flow', 'f'.repeat(32))
  const response = await fetch(url, { redirect: 'manual' })
  assert.equal(response.status, 303)
  assert.equal(
    response.headers.get('location'),
    `${origin}/api/local-mcp/portal/return?flow=${'f'.repeat(32)}`,
  )
  assert.ok(saved)
  assert.equal((await first.status()).expiresAt, issued.grantExpiresAt)
  await first.close()
  assert.equal(revocations, 0)
  saved = JSON.stringify({ ...issued, expiresAt: new Date(0).toISOString() })
  const second = agent(),
    third = agent()
  await assert.rejects(second.status(), /Try again later/)
  assert.equal(JSON.parse(saved).refreshToken, issued.refreshToken)
  offline = false
  const [status, result] = await Promise.all([second.status(), third.api('account')])
  assert.equal(status.connectionId, issued.connectionId)
  assert.equal(status.persistent, true)
  assert.equal(JSON.stringify(status).includes(renewed.refreshToken), false)
  assert.equal(JSON.stringify(status).includes(renewed.accessToken), false)
  assert.equal(result.paidGeneration, true)
  assert.equal(result.wallet.quota, 1250000)
  assert.equal(refreshes, 1)
  await second.logout()
  assert.equal(revocations, 1)
  assert.equal(saved, null)
  assert.equal((await third.status()).status, 'disconnected')
})

test('expired or revoked device grants are removed without sending pending work', async () => {
  let saved = JSON.stringify({
    accessToken: token,
    refreshToken: 'a'.repeat(64),
    connectionId: 'b'.repeat(16),
    duration: '1d',
    expiresAt: new Date(0).toISOString(),
    grantExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  })
  const api = new Stolas(
    { origin },
    async () => {},
    async (url) => {
      assert.equal(new URL(url).pathname, '/api/local-mcp/refresh')
      return new Response(null, { status: 401 })
    },
  )
  api.useStore(async () => ({
    getPassword: async () => saved,
    deleteCredential: async () => {
      saved = null
      return true
    },
    locked: (fn) => fn(),
  }))
  await assert.rejects(api.api('generate', { requestId: 'not-submitted' }), /stolas_login/)
  assert.equal(saved, null)
})

test('cancel, exchange and storage failures return safely without forwarding credentials', async (t) => {
  for (const failure of ['cancel', 'exchange', 'storage']) {
    let next
    const requests = []
    const agent = new Stolas(
      { origin },
      async (url) => {
        next = new URL(new URL(url).searchParams.get('next'), origin)
      },
      async (url, options) => {
        requests.push(options.method)
        assert.equal(url, origin + '/api/local-mcp/token')
        if (options.method === 'DELETE') return ok({ revoked: true })
        if (failure === 'exchange') return new Response(null, { status: 400 })
        return ok({
          accessToken: token,
          refreshToken: 'e'.repeat(64),
          duration: '30d',
          connectionId: 'f'.repeat(16),
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          grantExpiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
        })
      },
    )
    agent.useStore(async () => ({
      locked: async (callback) => callback(),
      getPassword: async () => undefined,
      setPassword: async () => { throw new Error('keychain locked') },
    }))
    t.after(() => agent.close())
    await agent.login()
    const callback = new URL(`http://127.0.0.1:${next.searchParams.get('port')}/callback`)
    callback.searchParams.set('state', next.searchParams.get('state'))
    if (failure === 'cancel') callback.searchParams.set('error', 'access_denied')
    else callback.searchParams.set('code', 'a'.repeat(64))
    callback.searchParams.set('flow', 'https://elsewhere.example')
    assert.equal((await fetch(callback, { redirect: 'manual' })).status, 400)
    callback.searchParams.set('flow', 'b'.repeat(32))
    const response = await fetch(callback, { redirect: 'manual' })
    assert.equal(response.status, 303)
    const suffix = failure === 'cancel' ? `?flow=${'b'.repeat(32)}` : ''
    assert.equal(response.headers.get('location'), `${origin}/api/local-mcp/portal/return${suffix}`)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const expected = { cancel: [], exchange: ['POST'], storage: ['POST', 'DELETE'] }
    assert.deepEqual(requests, expected[failure])
    assert.equal((await agent.status()).status, 'disconnected')
  }
})

test('native login binds state and PKCE; tools use only the delegated token and never return it', async (t) => {
  let target
  const requests = []
  const dir = await mkdtemp(join(tmpdir(), 'stolas-test-'))
  t.after(() => rm(dir, { recursive: true }))
  const api = new Stolas(
    { origin, drama: true, input: dir, output: dir },
    async (url) => {
      target = new URL(url)
    },
    async (url, opts) => {
      const path = new URL(url).pathname
      assert.equal(new URL(url).origin, origin)
      assert.equal(opts.redirect, 'error')
      if (path.endsWith('/token') && opts.method === 'POST') {
        const body = JSON.parse(opts.body)
        const next = new URL(target.searchParams.get('next'), origin)
        assert.equal(body.port, Number(next.searchParams.get('port')))
        assert.equal(
          createHash('sha256').update(body.verifier).digest('base64url'),
          next.searchParams.get('challenge'),
        )
        const expiresAt = new Date(Date.now() + 8 * 3600000 + 60000)
          .toISOString()
          .replace('Z', '+08:00')
        return ok({ accessToken: token, expiresAt })
      }
      assert.equal(opts.headers.get('Authorization'), `Bearer ${token}`)
      if (path.endsWith('/resources')) {
        assert.equal(opts.body.get('kind'), 'image')
        const file = opts.body.get('file')
        assert.equal(file.name, 'result.png')
        assert.equal(await file.text(), 'image data')
        return ok({ resourceId: 'file2' })
      }
      requests.push([path, opts.body && JSON.parse(opts.body)])
      if (path.endsWith('/file'))
        return new Response('image data', {
          headers: { 'content-type': 'image/png' },
        })
      if (path.endsWith('/account')) return Response.json({ code: 401 }, { status: 401 })
      if (path.endsWith('/dramas')) return ok({ project: { id: 'drama-1' } })
      if (path.endsWith('/screenshot')) return ok({ revision: 3, jpeg: '/9j/', legend: [] })
      if (path.endsWith('/canvases/scene'))
        return ok({
          id: 'scene',
          title: 'Scene',
          revision: 3,
          nodes: [{ id: 'pic', taskId: 'work', resourceId: 'file1', prompt: 'dawn' }],
          connections: [],
        })
      return ok({ id: 'task-1' })
    },
  )
  const server = createServer(api)
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  t.after(async () => {
    await api.logout()
    await client.close()
    await server.close()
  })
  const call = async (name, args = {}) => {
    const response = await client.callTool({ name, arguments: args })
    assert.ok(!JSON.stringify(response).includes(token))
    return response
  }
  assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'drama_create'))
  await call('stolas_login')
  assert.equal(target.pathname, '/api/auth/stolas/start')
  const next = new URL(target.searchParams.get('next'), origin)
  assert.equal(next.searchParams.get('drama'), '1')
  assert.equal(next.searchParams.has('renew'), false)
  const callback = new URL(`http://127.0.0.1:${next.searchParams.get('port')}/callback`)
  callback.searchParams.set('code', 'a'.repeat(64))
  callback.searchParams.set('flow', 'b'.repeat(32))
  callback.searchParams.set('state', 'bad')
  assert.equal((await fetch(callback)).status, 400)
  callback.searchParams.set('state', next.searchParams.get('state'))
  const result = await fetch(callback, { redirect: 'manual' })
  assert.equal(result.status, 303)
  assert.equal(
    result.headers.get('location'),
    `${origin}/api/local-mcp/portal/return?flow=${'b'.repeat(32)}`,
  )
  const args = {
    requestId: 'take-001',
    canvasId: 'scene',
    snapshotHash: 'd'.repeat(64),
    mode: 'video',
    channelId: 'main',
    channelModelKey: 'test',
    prompt: 'wind',
    videoGenerateAudio: false,
    referenceNodeIds: ['hero'],
  }
  assert.ok(!(await call('generate', args)).isError)
  assert.deepEqual(requests.at(-1), ['/api/local-mcp/generate', args])
  assert.equal((await call('generate', { ...args, durationSeconds: 0 })).isError, true)
  assert.equal((await call('canvas_read', { canvasId: '../admin' })).isError, true)
  assert.equal((await call('drama_start', { projectId: 'demo' })).isError, true)
  assert.equal(requests.length, 1)
  const sceneArgs = { canvasId: 'scene', revision: 3, requestId: 'action1' }
  assert.equal(
    (await call('canvas_delete_nodes', { ...sceneArgs, nodeIds: ['pic'] })).isError,
    true,
  )
  assert.equal(
    (
      await call('canvas_history', {
        canvasId: 'scene',
        action: 'undo',
        revision: 3,
      })
    ).isError,
    true,
  )
  assert.equal(requests.length, 1)
  assert.ok(
    !(
      await call('canvas_attach_resource', {
        ...sceneArgs,
        nodeId: 'pic',
        resourceId: 'file1',
      })
    ).isError,
  )
  assert.deepEqual(requests.at(-1), [
    '/api/local-mcp/canvases/scene/actions/attach',
    { revision: 3, requestId: 'action1', nodeId: 'pic', resourceId: 'file1' },
  ])
  assert.ok(!(await call('canvas_select_nodes', { canvasId: 'scene', nodeIds: [] })).isError)
  assert.deepEqual(requests.at(-1), [
    '/api/local-mcp/canvases/scene/view',
    { action: 'select', nodeIds: [] },
  ])
  const preview = await call('canvas_screenshot', { canvasId: 'scene' })
  assert.ok(preview.content.some((part) => part.type === 'image' && part.mimeType === 'image/jpeg'))
  const nodeArgs = { canvasId: 'scene', nodeId: 'pic' }
  assert.ok(!(await call('canvas_get_node_config', nodeArgs)).isError)
  assert.deepEqual(requests.at(-1), ['/api/local-mcp/canvases/scene/nodes/pic/config', undefined])
  const config = {
    ...sceneArgs,
    nodeId: 'film',
    options: { durationSeconds: 8, generateAudio: false },
  }
  assert.ok(!(await call('canvas_set_node_config', config)).isError)
  assert.deepEqual(requests.at(-1), [
    '/api/local-mcp/canvases/scene/actions/set-config',
    {
      nodeId: 'film',
      requestId: 'action1',
      revision: 3,
      options: config.options,
    },
  ])
  for (const options of [{ durationSeconds: 3601 }, { count: 129 }, { apiKey: 'not-allowed' }])
    assert.equal((await call('canvas_set_node_config', { ...config, options })).isError, true)
  for (const [name, route, nodes] of [
    ['canvas_run_node', 'node', { nodeId: 'pic' }],
    ['canvas_run_selection', 'selection', { nodeIds: ['pic', 'film'] }],
    ['canvas_run_workflow', 'workflow', { nodeIds: ['film', 'pic'] }],
    ['canvas_retry_node', 'retry', { nodeId: 'film', failedTaskId: 'failed-1' }],
  ]) {
    const body = { ...nodes, requestId: name, snapshotHash: 'a'.repeat(64) }
    const args = { ...body, canvasId: 'scene' }
    const before = requests.length
    assert.equal((await call(name, args)).isError, true)
    assert.equal((await call(name, { ...args, confirmed: true, prompt: 'changed' })).isError, true)
    assert.equal(requests.length, before)
    assert.ok(!(await call(name, { ...args, confirmed: true })).isError)
    assert.deepEqual(requests.at(-1), [
      `/api/local-mcp/canvases/scene/run/${route}`,
      { ...body, confirmed: true },
    ])
  }
  const exportArgs = {
    canvasId: 'scene',
    format: 'workflow',
    filename: 'scene.json',
  }
  assert.ok(!(await call('canvas_export', exportArgs)).isError)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'scene.json'), 'utf8')).nodes, [
    { id: 'pic', prompt: 'dawn' },
  ])
  assert.equal((await call('canvas_export', exportArgs)).isError, true)
  assert.equal(
    (
      await call('canvas_export', {
        ...exportArgs,
        filename: '../outside.json',
      })
    ).isError,
    true,
  )
  assert.equal((await call('get_task')).isError, true)
  assert.ok(!(await call('get_task', { requestId: args.requestId })).isError)
  assert.equal(requests.at(-1)[0], '/api/local-mcp/requests/take-001/task')
  assert.ok(
    !(
      await call('drama_create', {
        name: 'Demo',
        sourceFormat: 'script',
        chapters: [{ title: 'Pilot', text: 'A story' }],
      })
    ).isError,
  )
  assert.equal(requests.at(-1)[0], '/api/local-mcp/dramas')
  const scene = { requestId: 'shot-01', title: 'Train arrival' }
  assert.ok(!(await call('drama_canvas_create', { projectId: 'drama-1', ...scene })).isError)
  assert.deepEqual(requests.at(-1), ['/api/local-mcp/dramas/drama-1/canvas', scene])
  assert.equal(
    (
      await call('asset_download', {
        resourceId: 'file1',
        filename: '../escape.png',
      })
    ).isError,
    true,
  )
  assert.ok(
    !(
      await call('asset_download', {
        resourceId: 'file1',
        filename: 'result.png',
      })
    ).isError,
  )
  assert.equal(await readFile(join(dir, 'result.png'), 'utf8'), 'image data')
  assert.equal(
    (
      await call('asset_download', {
        resourceId: 'file1',
        filename: 'result.png',
      })
    ).isError,
    true,
  )
  assert.equal(
    (
      await call('asset_download', {
        resourceId: 'file1',
        filename: 'wrong.mp4',
      })
    ).isError,
    true,
  )
  assert.match((await call('asset_upload', { filename: 'result.png' })).content[0].text, /file2/)
  await link(join(dir, 'result.png'), join(dir, 'alias.png'))
  assert.equal((await call('asset_upload', { filename: 'alias.png' })).isError, true)
  assert.equal((await call('asset_upload', { filename: '../private.png' })).isError, true)
  assert.equal((await call('account_info')).isError, true)
  assert.match((await call('canvas_list')).content[0].text, /stolas_login/)
})

test('no arbitrary API hosts, credentials or plaintext origins in client configuration', () => {
  for (const url of [
    'http://canvas.example.com',
    'https://user:pw@example.com',
    'https://example.com/path',
    'https://example.com?token=secret',
  ]) {
    assert.throws(() => new Stolas({ origin: url }))
  }
})
