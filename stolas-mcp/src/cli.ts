#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Stolas } from './client.js'
import { createServer } from './tools.js'

const { values } = parseArgs({
  options: {
    origin: { type: 'string', default: 'https://canvas.stolas.cc' },
    drama: { type: 'boolean', default: false },
    'input-dir': { type: 'string' },
    'output-dir': { type: 'string' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log(
    'stolas-mcp [--drama] [--input-dir <absolute folder>] [--output-dir <absolute folder>] [--origin <HTTPS Canvas origin>]',
  )
} else {
  const api = new Stolas({
    origin: values.origin,
    drama: values.drama,
    input: values['input-dir'],
    output: values['output-dir'],
  })
  const server = createServer(api)
  const stop = async () => {
    await api.logout().catch(() => {})
    await server.close()
  }
  process.stdin.once('end', stop)
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  await server.connect(new StdioServerTransport())
}
