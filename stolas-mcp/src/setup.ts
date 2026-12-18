import { constants } from 'node:fs'
import { copyFile, lstat, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Only used by the local CLI. No tool accepts a path or installs files.
async function directory(parent: string, name: string) {
  const path = join(parent, name)
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const entry = await lstat(path)
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error(`Expected an ordinary directory: ${path}`)
    }
  }
  return path
}

export async function mediaFolders() {
  const root = await directory(homedir(), 'Stolas')
  return { input: await directory(root, 'Input'), output: await directory(root, 'Output') }
}

export async function installSkills(client: string | undefined, drama: boolean) {
  if (client !== 'codex' && client !== 'claude') {
    throw new Error('Specify --client codex or --client claude.')
  }
  const settings = await directory(homedir(), client === 'codex' ? '.agents' : '.claude')
  const root = await directory(settings, 'skills')
  const names = ['stolas-creation', 'stolas-canvas']
  if (drama) names.push('stolas-drama')
  for (const name of names) {
    const target = join(root, name)
    try {
      await mkdir(target, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      console.log(`Skipped existing ${target}. Back it up and move it aside to reinstall.`)
      continue
    }
    const source = new URL(`../skills/${name}/`, import.meta.url)
    if (client === 'codex') {
      const agents = await directory(target, 'agents')
      await copyFile(
        new URL('agents/openai.yaml', source),
        join(agents, 'openai.yaml'),
        constants.COPYFILE_EXCL,
      )
    }
    await copyFile(new URL('SKILL.md', source), join(target, 'SKILL.md'), constants.COPYFILE_EXCL)
    console.log(`Installed ${target}`)
  }
}
