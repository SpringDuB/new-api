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
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { version } from '../../../../../stolas-mcp/package.json'
import { ConnectAgents } from '../index'

afterEach(() => vi.unstubAllEnvs())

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
    screen.getByRole('link', { name: 'Manage authorizations' })
  ).toHaveAttribute('href', 'https://studio.example.com:8443/mcp/connect')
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
