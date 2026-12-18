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
import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import metadata from '../../stolas-mcp/package.json' with { type: 'json' }

// Keep the self-hosted archive available alongside the npm installation path.
const source = path.resolve(import.meta.dirname, '../../stolas-mcp')
const output = path.resolve(import.meta.dirname, '../public/stolas/mcp')
const staging = await mkdtemp(path.join(tmpdir(), 'stolas-mcp-'))
try {
  const entry = path.join(staging, metadata.bin[metadata.name])
  await mkdir(path.dirname(entry))
  await copyFile(
    path.join(source, 'package.json'),
    path.join(staging, 'package.json')
  )
  await copyFile(path.join(source, 'LICENSE'), path.join(staging, 'LICENSE'))
  for (const skill of ['stolas-creation', 'stolas-canvas', 'stolas-drama']) {
    const folder = path.join('skills', skill)
    await mkdir(path.join(staging, folder, 'agents'), { recursive: true })
    for (const file of ['SKILL.md', 'agents/openai.yaml']) {
      await copyFile(
        path.join(source, folder, file),
        path.join(staging, folder, file)
      )
    }
  }
  execFileSync(
    process.execPath,
    [
      'build',
      path.join(source, 'src/cli.ts'),
      '--target=node',
      '--packages=external',
      '--outfile',
      entry,
    ],
    { stdio: 'inherit' }
  )
  await chmod(entry, 0o755)
  await mkdir(output, { recursive: true })
  execFileSync(
    process.execPath,
    [
      'pm',
      'pack',
      '--ignore-scripts',
      '--quiet',
      '--filename',
      path.join(output, `stolas-mcp-${metadata.version}.tgz`),
    ],
    { cwd: staging, stdio: 'inherit' }
  )
} finally {
  await rm(staging, { recursive: true, force: true })
}
