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

test('spending defaults to blocked, fractional limits are validated and extra scopes require a choice', async () => {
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
      budget: 0,
      live: false,
      drama: false,
      unlimitedConfirmed: false,
    })
  )
  await user.click(screen.getByRole('radio', { name: 'Limit spending' }))
  expect(allow).toBeDisabled()
  const field = screen.getByRole('textbox', { name: 'Limit in Stolas credits' })
  for (const invalid of ['-1', '0', '0.0000001', '1000000000']) {
    await user.clear(field)
    await user.type(field, invalid)
    expect(allow).toBeDisabled()
  }
  await user.clear(field)
  await user.type(field, '0.000001')
  await user.click(screen.getByRole('checkbox', { name: /Share selections/ }))
  await user.click(screen.getByRole('button', { name: 'Codex' }))
  await user.click(allow)
  expect(decide).toHaveBeenLastCalledWith(
    expect.objectContaining({ client: 'codex', live: true, budget: 0.000001 })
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
      budget: 0,
    })
  )
})

test('unlimited requires a second explicit confirmation and drama is optional', async () => {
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
  await user.click(screen.getByRole('radio', { name: 'Unlimited spending' }))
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
      budget: -1,
      unlimitedConfirmed: true,
      drama: true,
    })
  )
})

test('rejects an insecure handoff and closes only the unused blank popup', async () => {
  dashboardSession()
  const user = userEvent.setup()
  const flow = 'a'.repeat(32)
  window.history.replaceState(null, '', `/agents/authorize#${flow}`)
  const popup = {
    opener: window,
    document: { title: '' },
    location: { replace: vi.fn() },
    close: vi.fn(),
  }
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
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
  expect(popup.opener).toBeNull()
  expect(popup.location.replace).not.toHaveBeenCalled()
  expect(popup.close).toHaveBeenCalledOnce()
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
        data: { success: true, data: { status } },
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
      budget: 1,
      remainingBudget: 0.000001,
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
  expect(screen.getAllByText('0.000001 of 1 credits remaining')).toHaveLength(2)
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

test('edits a device limit only after verifying the reviewed amount and grant version', async () => {
  dashboardSession()
  const user = userEvent.setup()
  const id = 'b'.repeat(16)
  const scope = 'canvas.agent.authorize'
  const changes: unknown[] = []
  let proofContext: unknown
  const grant = {
    id,
    deviceName: 'Studio laptop',
    duration: 'trusted',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    budget: 2,
    budgetVersion: 4,
    remainingBudget: 1,
    live: false,
    drama: false,
  }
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
    } else if (body.action === 'list') {
      data = { status: 'listed', grants: [grant] }
    } else {
      changes.push({ body, proof: config.headers.get('X-Security-Proof') })
      grant.budget = 4
      grant.remainingBudget = 3
      data = { status: 'updated' }
    }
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
  expect(await screen.findByText('Studio laptop')).toBeVisible()
  expect(screen.getByText('Until revoked')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Edit spending limit' }))
  const edit = within(await screen.findByRole('alertdialog'))
  const amount = edit.getByLabelText('Limit in Stolas credits')
  await user.clear(amount)
  await user.type(amount, '4')
  await user.click(edit.getByRole('button', { name: 'Save changes' }))
  expect(changes).toHaveLength(0)
  const verify = within(
    await screen.findByRole('dialog', { name: 'Edit spending limit' })
  )
  await user.type(
    verify.getByLabelText('Password', { selector: 'input' }),
    'fixture-password'
  )
  await user.click(verify.getByRole('button', { name: 'Verify' }))
  expect(await screen.findByText('3 of 4 credits remaining')).toBeVisible()
  expect(proofContext).toEqual({
    target: id,
    duration: 'budget',
    budget: '4',
    version: 4,
    live: false,
    drama: false,
  })
  expect(changes).toEqual([
    {
      body: {
        subject: 42,
        action: 'budget',
        connection: id,
        budget: 4,
        budgetVersion: 4,
        unlimitedConfirmed: false,
      },
      proof: 'fixture-proof',
    },
  ])
})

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

test('copies commands from the verified npm release and explains skill backups', async () => {
  vi.stubEnv('STOLAS_MCP_NPM_VERSION', version)
  const user = userEvent.setup()
  renderPage(true, 'https://studio.example.com:8443/')
  const copy = async (name: string) => {
    await user.click(screen.getByRole('button', { name }))
    return navigator.clipboard.readText()
  }
  expect(
    screen.getByRole('tab', { name: 'Manage authorizations' })
  ).toHaveAttribute('aria-selected', 'false')
  const runner = `npx --yes --registry=https://registry.npmjs.org/ stolas-studio-mcp@${version}`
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

test('keeps both commands on the site until the npm release is verified', async () => {
  vi.stubEnv('STOLAS_MCP_NPM_VERSION', '')
  const user = userEvent.setup()
  renderPage(true, 'https://studio.example.com/')
  const archive = `${window.location.origin}/stolas/mcp/stolas-mcp-${version}.tgz`
  await user.click(screen.getByRole('button', { name: 'Copy MCP command' }))
  expect(await navigator.clipboard.readText()).toBe(
    `codex mcp add stolas -- npx --yes ${archive} --origin https://studio.example.com`
  )
  await user.click(screen.getByRole('button', { name: 'Copy skills command' }))
  expect(await navigator.clipboard.readText()).toBe(
    `npx --yes ${archive} install-skills --client codex`
  )
})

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
