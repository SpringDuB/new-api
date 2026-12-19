import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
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
  // Keep staging and backups out of the client's skill discovery tree. An
  // exclusive directory also prevents two installers from interleaving swaps.
  const staging = join(settings, '.stolas-skills-install')
  await mkdir(staging, { mode: 0o700 })
  const entries = names.map((name) => ({
    name,
    target: join(root, name),
    staged: join(staging, name),
    existing: false,
    backup: '',
    installed: false,
  }))
  let backups = ''
  try {
    // Validate every destination and prepare every new file before moving
    // anything. A missing package file must not disrupt an existing install.
    for (const entry of entries) {
      const current = await lstat(entry.target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (current && (!current.isDirectory() || current.isSymbolicLink())) {
        throw new Error(`Expected an ordinary directory: ${entry.target}`)
      }
      entry.existing = !!current
      const source = new URL(`../skills/${entry.name}/`, import.meta.url)
      await mkdir(entry.staged, { mode: 0o700 })
      if (client === 'codex') {
        const agents = await directory(entry.staged, 'agents')
        await copyFile(
          new URL('agents/openai.yaml', source),
          join(agents, 'openai.yaml'),
          constants.COPYFILE_EXCL,
        )
      }
      await copyFile(
        new URL('SKILL.md', source),
        join(entry.staged, 'SKILL.md'),
        constants.COPYFILE_EXCL,
      )
    }
    if (entries.some((entry) => entry.existing)) {
      const parent = await directory(settings, 'stolas-skill-backups')
      backups = await mkdtemp(join(parent, `${new Date().toISOString().replaceAll(':', '-')}-`))
      console.log(`Backup directory: ${backups}`)
    }
    for (const entry of entries) {
      if (entry.existing) {
        const backup = join(backups, entry.name)
        await rename(entry.target, backup)
        entry.backup = backup
      }
      await rename(entry.staged, entry.target)
      entry.installed = true
    }
  } catch (cause) {
    const errors = [cause]
    for (const entry of entries.reverse()) {
      try {
        if (entry.installed) await rename(entry.target, entry.staged)
        if (entry.backup) await rename(entry.backup, entry.target)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `Rollback incomplete. Check ${root} and ${backups}.`)
    }
    throw cause
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  for (const entry of entries) {
    console.log(`${entry.backup ? 'Updated' : 'Installed'} ${entry.target}`)
  }
}
