#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import metadata from '../package.json' with { type: 'json' }
import { Stolas } from './client.js'
import { deviceStore } from './device.js'
import { installSkills, mediaFolders } from './setup.js'
import { createServer } from './tools.js'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    origin: { type: 'string', default: 'https://canvas.stolas.cc' },
    drama: { type: 'boolean', default: false },
    client: { type: 'string' },
    'local-media': { type: 'boolean' },
    'input-dir': { type: 'string' },
    'output-dir': { type: 'string' },
    help: { type: 'boolean' },
    version: { type: 'boolean' },
  },
})
if (values.version) {
  console.log(metadata.version)
} else if (values.help) {
  console.log(
    `Stolas Studio MCP ${metadata.version}\n` +
      'stolas-studio-mcp [--drama] [--local-media | --input-dir <absolute folder> --output-dir <absolute folder>] [--origin <HTTPS Canvas origin>]\n' +
      'stolas-studio-mcp install-skills --client codex|claude [--drama]\n' +
      'Existing skills are backed up outside the skills directory before updating.',
  )
} else if (positionals.length === 1 && positionals[0] === 'install-skills') {
  await installSkills(values.client, values.drama)
} else if (positionals.length || values.client !== undefined) {
  throw new Error('Unknown command. Run stolas-studio-mcp --help.')
} else {
  if (
    values['local-media'] &&
    (values['input-dir'] !== undefined || values['output-dir'] !== undefined)
  ) {
    throw new Error('Use --local-media or custom directories, not both.')
  }
  const folders = values['local-media']
    ? await mediaFolders()
    : { input: values['input-dir'], output: values['output-dir'] }
  const api = new Stolas({
    origin: values.origin,
    drama: values.drama,
    ...folders,
  })
  const server = createServer(api)
  server.server.oninitialized = () => {
    const host = server.server.getClientVersion()?.name
    if (host)
      api.useStore(() => deviceStore(api.origin, host, values.drama, folders.input, folders.output))
  }
  const stop = async () => {
    await api.close().catch(() => {})
    await server.close()
  }
  process.stdin.once('end', stop)
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  await server.connect(new StdioServerTransport())
}
