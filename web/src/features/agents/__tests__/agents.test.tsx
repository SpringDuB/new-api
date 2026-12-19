/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { version } from '../../../../../stolas-mcp/package.json'
import { AuthorizeAgent } from '../authorize'
import { ConsentForm } from '../consent-form'
import { ConnectAgents } from '../index'

const adapter = api.defaults.adapter
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  api.defaults.adapter = adapter
  useAuthStore.getState().auth.reset()
  window.history.replaceState(null, '', '/')
})

function dashboardSession() {
  const now = Math.floor(Date.now() / 1000)
  useAuthStore.getState().auth.setBundle({
    user: { id: 42, role: 1, username: 'creator' },
    access_token: 'fixture',
    access_expires_at: now + 3600,
    token_type: 'Bearer',
    session: {
      sid: 'fixture-session',
      login_method: 'password',
      ip: '',
      user_agent: '',
      current: true,
      created_at: now,
      last_active_at: now,
      expires_at: now + 3600,
    },
  })
}

test('paid generation defaults to off and no separate spending limit is offered', async () => {
  const user = userEvent.setup()
  const decide = vi.fn()
  render(
    <ConsentForm
      name='Creator'
      username='creator'
      canOfferDrama={false}
      busy={false}
      onDecision={decide}
    />
  )
  const allow = screen.getByRole('button', { name: 'Allow access' })
  expect(decide).not.toHaveBeenCalled()
  expect(
    screen.queryByRole('checkbox', { name: /short dramas/ })
  ).not.toBeInTheDocument()
  await user.click(allow)
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'allow',
      paidGeneration: false,
      live: false,
      drama: false,
    })
  )
  expect(decide.mock.calls[0][0]).not.toHaveProperty('budget')
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  expect(
    screen.queryByLabelText('Limit in Stolas credits')
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('checkbox', { name: /Share selections/ }))
  await user.click(screen.getByRole('button', { name: 'Codex' }))
  await user.click(allow)
  expect(decide).toHaveBeenLastCalledWith(
    expect.objectContaining({
      client: 'codex',
      live: true,
      paidGeneration: false,
    })
  )
})

test('renewable devices default to 30 days and send the selected duration and device label', async () => {
  const user = userEvent.setup()
  const decide = vi.fn()
  render(
    <ConsentForm
      name='Creator'
      username='creator'
      canOfferDrama={false}
      renewable
      busy={false}
      onDecision={decide}
    />
  )
  const term = screen.getByRole('combobox', { name: 'Authorization duration' })
  expect(term).toHaveTextContent('30 days')
  await user.type(
    screen.getByLabelText('Device name (optional)'),
    '  Studio laptop '
  )
  await user.click(term)
  expect(await screen.findAllByRole('option')).toHaveLength(6)
  await user.click(screen.getByRole('option', { name: 'Until revoked' }))
  expect(screen.getByText(/90 days without renewal/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Allow access' }))
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({
      duration: 'trusted',
      deviceName: 'Studio laptop',
      paidGeneration: false,
    })
  )
})

test('wallet access requires a second explicit confirmation and drama is optional', async () => {
  const user = userEvent.setup()
  const decide = vi.fn()
  render(
    <ConsentForm
      name='Creator'
      username='creator'
      canOfferDrama
      busy={false}
      onDecision={decide}
    />
  )
  await user.click(screen.getByRole('checkbox', { name: /short dramas/ }))
  await user.click(
    screen.getByRole('checkbox', { name: /Allow paid generation/ })
  )
  await user.click(screen.getByRole('button', { name: 'Allow access' }))
  const dialog = within(await screen.findByRole('alertdialog'))
  const confirm = dialog.getByRole('button', { name: 'Allow access' })
  expect(confirm).toBeDisabled()
  expect(decide).not.toHaveBeenCalled()
  await user.click(dialog.getByRole('checkbox'))
  await user.click(confirm)
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'allow',
      paidGeneration: true,
      drama: true,
    })
  )
})

test('rejects an insecure handoff without opening a second window', async () => {
  dashboardSession()
  const user = userEvent.setup()
  const flow = 'a'.repeat(32)
  window.history.replaceState(null, '', `/agents/authorize#${flow}`)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const requests: unknown[] = []
  api.defaults.adapter = async (config) => {
    const body = JSON.parse(config.data)
    requests.push(body)
    const data =
      body.action === 'preview'
        ? { status: 'pending' }
        : {
            status: 'decided',
            ticket: 'b'.repeat(64),
            canvas: 'http://studio.example',
          }
    return {
      data: { success: true, data },
      status: 200,
      statusText: 'OK',
      config,
      headers: {},
    }
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthorizeAgent />
    </QueryClientProvider>
  )
  await user.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(await screen.findByText('Connection not confirmed')).toBeVisible()
  expect(requests).toEqual([
    { action: 'preview', flow, subject: 42 },
    { action: 'deny', flow, subject: 42 },
  ])
  expect(open).not.toHaveBeenCalled()
})

test('a recently verified login can approve a device without a second password or popup', async () => {
  dashboardSession()
  const user = userEvent.setup()
  const flow = 'a'.repeat(32)
  window.history.replaceState(null, '', `/agents/authorize#${flow}`)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const requests: string[] = []
  api.defaults.adapter = async (config) => {
    const body = JSON.parse(config.data ?? '{}')
    requests.push(body.action || config.url)
    const data =
      body.action === 'preview'
        ? { status: 'pending', renewable: true, recentLogin: true }
        : { status: 'failed' }
    return {
      data: { success: true, data },
      status: 200,
      statusText: 'OK',
      config,
      headers: {},
    }
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthorizeAgent />
    </QueryClientProvider>
  )
  await user.click(await screen.findByRole('button', { name: 'Allow access' }))
  expect(await screen.findByText('Connection not confirmed')).toBeVisible()
  expect(requests).toEqual(['preview', 'allow'])
  expect(open).not.toHaveBeenCalled()
})

test.each([
  ['failed', 'Connection not confirmed'],
  ['cancelled', 'Request cancelled'],
  ['connected', 'Agent connected'],
])(
  'only reports an exchanged connection for the verified result: %s',
  async (status, title) => {
    dashboardSession()
    const flow = 'a'.repeat(32)
    window.history.replaceState(null, '', `/agents/authorize#result:${flow}`)
    const requests: unknown[] = []
    api.defaults.adapter = async (config) => {
      requests.push(JSON.parse(config.data))
      return {
        data: {
          success: true,
          data: {
            status,
            grant: {
              id: '1'.repeat(16),
              duration: '30d',
              createdAt: '2026-12-19T12:00:00Z',
              expiresAt: '2027-01-18T12:00:00Z',
              paidGeneration: false,
              live: true,
              drama: false,
            },
          },
        },
        status: 200,
        statusText: 'OK',
        config,
        headers: {},
      }
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthorizeAgent />
      </QueryClientProvider>
    )
    expect(await screen.findByRole('heading', { name: title })).toBeVisible()
    expect(requests).toEqual([{ action: 'result', flow, subject: 42 }])
    expect(screen.queryByRole('button', { name: 'Allow access' })).toBeNull()
    if (status === 'connected') {
      expect(screen.getByText('30 days')).toBeVisible()
      expect(screen.getByText('Paid generation')).toBeVisible()
      expect(screen.getAllByText('Disabled')).toHaveLength(2)
      expect(screen.getByText('Enabled')).toBeVisible()
    } else {
      expect(screen.queryByText('30 days')).toBeNull()
    }
  }
)

test('the management tab lists grants and only revokes the chosen ID after confirmation', async () => {
  dashboardSession()
  const user = userEvent.setup()
  const ids = ['a'.repeat(16), 'b'.repeat(16)]
  const requests: unknown[] = []
  api.defaults.adapter = async (config) => {
    const body = JSON.parse(config.data)
    requests.push(body)
    const grants = ids.map((id) => ({
      id,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      paidGeneration: id === 'a'.repeat(16),
      live: false,
      drama: true,
    }))
    if (body.action === 'revoke') ids.shift()
    const data =
      body.action === 'list'
        ? { status: 'listed', grants }
        : { status: 'revoked' }
    return {
      data: { success: true, data },
      status: 200,
      statusText: 'OK',
      config,
      headers: {},
    }
  }
  renderPage(true, 'https://canvas.example.com')
  await user.click(screen.getByRole('tab', { name: 'Manage authorizations' }))
  const first = await screen.findByRole('button', { name: `Revoke ${ids[0]}` })
  expect(screen.getByText('Paid generation')).toBeVisible()
  expect(screen.getByText('Paid generation off')).toBeVisible()
  expect(screen.queryByText('Edit spending limit')).not.toBeInTheDocument()
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  await user.click(first)
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(requests).toEqual([{ subject: 42, action: 'list' }])
  await user.click(dialog.getByRole('button', { name: 'Revoke' }))
  expect(await screen.findByText('bbbbbbbbbbbbbbbb')).toBeVisible()
  expect(requests[1]).toEqual({
    action: 'revoke',
    connection: 'aaaaaaaaaaaaaaaa',
    subject: 42,
  })
})

test.each([false, true])(
  'requires a bound proof for paid access without a fresh login (expired during consent: %s)',
  async (expired) => {
    dashboardSession()
    const user = userEvent.setup()
    const flow = 'a'.repeat(32)
    window.history.replaceState(null, '', `/agents/authorize#${flow}`)
    vi.spyOn(window, 'open').mockReturnValue(null)
    const scope = 'canvas.agent.authorize'
    const changes: unknown[] = []
    let challenges = 0
    let proofContext: unknown
    api.defaults.adapter = async (config) => {
      const body = config.data ? JSON.parse(config.data) : {}
      let data: unknown
      if (config.url === '/api/verify/methods') {
        data = {
          scope,
          methods: [{ method: 'password', available: true }],
          oauth_providers: [],
          password_encryption_enabled: false,
        }
      } else if (config.url === '/api/verify') {
        proofContext = body.context
        data = {
          proof_token: 'fixture-proof',
          expires_at: 9999999999,
          method: 'password',
          scope,
        }
      } else if (body.action === 'preview') {
        data = { status: 'pending', renewable: false, recentLogin: expired }
      } else if (expired && !config.headers.has('X-Security-Proof')) {
        challenges++
        throw new AxiosError('Forbidden', 'ERR_BAD_REQUEST', config, null, {
          status: 403,
          statusText: 'Forbidden',
          headers: {},
          config,
          data: { success: false, code: 'SECURITY_PROOF_REQUIRED' },
        })
      } else {
        changes.push({ body, proof: config.headers.get('X-Security-Proof') })
        data = { status: 'failed' }
      }
      return {
        data: { success: true, data },
        status: 200,
        statusText: 'OK',
        config,
        headers: {},
      }
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthorizeAgent />
      </QueryClientProvider>
    )
    await user.click(
      await screen.findByRole('checkbox', { name: /Allow paid generation/ })
    )
    await user.click(screen.getByRole('button', { name: 'Allow access' }))
    const consent = within(await screen.findByRole('alertdialog'))
    await user.click(consent.getByRole('checkbox'))
    await user.click(consent.getByRole('button', { name: 'Allow access' }))
    expect(changes).toHaveLength(0)
    const verify = within(
      await screen.findByRole('dialog', { name: 'Authorize device' })
    )
    expect(challenges).toBe(expired ? 1 : 0)
    await user.type(
      verify.getByLabelText('Password', { selector: 'input' }),
      'fixture-password'
    )
    await user.click(verify.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByText('Connection not confirmed')).toBeVisible()
    expect(proofContext).toEqual({
      target: flow,
      duration: '1h',
      paidGeneration: true,
      live: false,
      drama: false,
    })
    expect(changes).toEqual([
      {
        body: {
          subject: 42,
          action: 'allow',
          flow,
          duration: '1h',
          paidGeneration: true,
          client: '',
          deviceName: '',
          platform: expect.any(String),
          live: false,
          drama: false,
        },
        proof: 'fixture-proof',
      },
    ])
  }
)

function renderPage(enabled: boolean, origin: string) {
  const client = new QueryClient()
  client.setQueryData(['status'], {
    canvas_enabled: enabled,
    canvas_url: origin,
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectAgents />
    </QueryClientProvider>
  )
}

test('registers both clients and installs skills with the official npm latest tag', async () => {
  vi.stubEnv('STOLAS_MCP_NPM_TAG', 'latest')
  const user = userEvent.setup()
  renderPage(true, 'https://studio.example.com:8443/')
  const copy = async (name: string) => {
    await user.click(screen.getByRole('button', { name }))
    return navigator.clipboard.readText()
  }
  expect(
    screen.getByRole('tab', { name: 'Manage authorizations' })
  ).toHaveAttribute('aria-selected', 'false')
  const runner =
    'npx --yes --registry=https://registry.npmjs.org/ stolas-studio-mcp@latest'
  expect(await copy('Copy MCP command')).toBe(
    `codex mcp add stolas -- ${runner} --origin https://studio.example.com:8443`
  )
  expect(screen.getByText('Register Stolas Studio MCP')).toBeInTheDocument()
  expect(
    screen.getByText(/backs up existing Stolas skills/i)
  ).toBeInTheDocument()
  expect(screen.queryByText('stolas-drama')).not.toBeInTheDocument()
  const skills = await copy('Copy skills command')
  expect(skills).toBe(`${runner} install-skills --client codex`)
  await user.click(screen.getByRole('button', { name: 'Claude Code' }))
  await user.click(screen.getByRole('switch', { name: 'Short drama mode' }))
  await user.click(screen.getByRole('switch', { name: 'Local media' }))
  await user.click(screen.getByRole('checkbox', { name: 'Windows' }))
  expect(await copy('Copy MCP command')).toBe(
    `claude mcp add --transport stdio --scope user stolas -- cmd /d /c ${runner} --origin https://studio.example.com:8443 --drama --local-media`
  )
  expect(await copy('Copy skills command')).toBe(
    `${runner} install-skills --client claude --drama`
  )
  expect(screen.getByText('stolas-drama')).toBeInTheDocument()
  expect(await copy('Copy prompt · stolas-drama')).toMatch(
    /Do not start production/
  )
  expect(await copy('Copy removal command')).toBe(
    'claude mcp remove --scope user stolas'
  )
  expect(await copy('Copy login prompt')).toMatch(/do not generate/i)
  await user.click(screen.getByRole('switch', { name: 'Short drama mode' }))
  expect(screen.queryByText('stolas-drama')).not.toBeInTheDocument()
  expect(await copy('Copy skills command')).toMatch(/--client claude$/)
})

test.each(['', 'next'])(
  'keeps both commands on the site without a verified latest tag (%s)',
  async (tag) => {
    vi.stubEnv('STOLAS_MCP_NPM_TAG', tag)
    const user = userEvent.setup()
    renderPage(true, 'https://studio.example.com/')
    const archive = `${window.location.origin}/stolas/mcp/stolas-mcp-${version}.tgz`
    await user.click(screen.getByRole('button', { name: 'Copy MCP command' }))
    expect(await navigator.clipboard.readText()).toBe(
      `codex mcp add stolas -- npx --yes ${archive} --origin https://studio.example.com`
    )
    await user.click(
      screen.getByRole('button', { name: 'Copy skills command' })
    )
    expect(await navigator.clipboard.readText()).toBe(
      `npx --yes ${archive} install-skills --client codex`
    )
  }
)

test.each([
  [false, 'https://studio.example'],
  [true, 'http://studio.example'],
  [true, 'https://user@studio.example'],
  [true, 'https://studio.example&echo'],
  [true, 'https://studio.example/?private=secret'],
] as const)(
  'does not offer commands or links for unavailable or unsafe Canvas settings (%s, %s)',
  (enabled, origin) => {
    renderPage(enabled, origin)
    expect(screen.getByText('Agent connection unavailable')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Copy MCP command' })
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  }
)
