import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import lockfile from 'proper-lockfile'

export type DeviceStore = {
  getPassword(): Promise<string | null>
  setPassword(value: string): Promise<void>
  deleteCredential(): Promise<boolean>
  locked<T>(fn: () => Promise<T>): Promise<T>
}

// Each host and permission profile has its own entry. Never store the
// credential in configuration, an environment variable or the lock directory.
export async function deviceStore(
  origin: string,
  host: string,
  drama: boolean,
  input?: string,
  output?: string,
): Promise<DeviceStore | undefined> {
  const id = createHash('sha256')
    .update(JSON.stringify([origin, host, drama, input, output]))
    .digest('hex')
  try {
    const { AsyncEntry } = await import('@napi-rs/keyring')
    const entry = new AsyncEntry('Stolas Studio MCP', id, { linux: { store: 'secret-service' } })
    await entry.getPassword()
    const dir = join(homedir(), '.stolas', 'locks')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return {
      getPassword: () => entry.getPassword(),
      setPassword: (value) => entry.setPassword(value),
      deleteCredential: () => entry.deleteCredential(),
      async locked(fn) {
        // Re-read inside this cross-process lock: two agent windows may
        // otherwise redeem the same one-time refresh token simultaneously.
        const release = await lockfile.lock(join(dir, id), {
          realpath: false,
          stale: 45_000,
          retries: { retries: 40, minTimeout: 50, maxTimeout: 500, randomize: true },
        })
        try {
          return await fn()
        } finally {
          await release()
        }
      },
    }
  } catch {
    // On headless Linux, locked keychains, etc. offer only a temporary login.
    return undefined
  }
}
