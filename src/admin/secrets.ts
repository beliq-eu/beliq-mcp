import { lstat, mkdir, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

/** The folder under BELIQ_OUTPUT_DIR that holds new secrets, one file each. */
export const SECRETS_DIR = 'secrets'
const DIR_MODE = 0o700
const FILE_MODE = 0o600
// The API names a key by a UUID. Anything else is refused before it becomes part of a path.
const KEY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A reason the secret cannot be written, as text the model can pass on to the person. */
export class SecretFileError extends Error {}

/**
 * Make sure `<outputDir>/secrets` exists as a folder only this user can open,
 * with a `.gitignore` that ignores everything in it, and return its path.
 * Refuses a folder that is a link, is owned by someone else, or can be read by
 * others, rather than changing it: it may not be ours.
 */
export async function prepareSecretsDir(outputDir: string | undefined): Promise<string> {
  if (!outputDir) {
    throw new SecretFileError(
      'BELIQ_OUTPUT_DIR is not set, so there is nowhere to put the new secret. Ask the person who set up this server to set BELIQ_OUTPUT_DIR to an absolute folder path and restart it.'
    )
  }
  if (!isAbsolute(outputDir)) {
    throw new SecretFileError(`BELIQ_OUTPUT_DIR is '${outputDir}', which is not an absolute path.`)
  }
  // The named folder may be reached through a link, such as /tmp on macOS; only secrets/ may not.
  const base = await stat(outputDir).catch(() => undefined)
  if (!base?.isDirectory()) {
    throw new SecretFileError(`BELIQ_OUTPUT_DIR, ${outputDir}, is not an existing folder.`)
  }
  const dir = join(outputDir, SECRETS_DIR)
  try {
    await mkdir(dir, { mode: DIR_MODE })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  const info = await lstat(dir)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new SecretFileError(`${dir} is not a plain folder. Move it away, or name another BELIQ_OUTPUT_DIR.`)
  }
  // Windows keeps access in ACLs, which these POSIX bits do not show.
  if (process.platform !== 'win32') {
    if (process.getuid && info.uid !== process.getuid()) {
      throw new SecretFileError(`${dir} belongs to another user. Name another BELIQ_OUTPUT_DIR.`)
    }
    if ((info.mode & 0o777) !== DIR_MODE) {
      throw new SecretFileError(
        `${dir} has mode ${(info.mode & 0o777).toString(8)}, and a folder for secrets needs 700. Run chmod 700 on it, or name another BELIQ_OUTPUT_DIR.`
      )
    }
  }
  try {
    await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx', mode: FILE_MODE })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  return dir
}

/** Write a new key's secret to `<dir>/<key id>.key`, mode 600, never over an existing file. Returns the path. */
export async function writeSecretFile(dir: string, keyId: string, secret: string): Promise<string> {
  if (!KEY_ID.test(keyId)) throw new SecretFileError(`The API named the key '${keyId}', which is not a UUID.`)
  const file = join(dir, `${keyId}.key`)
  await writeFile(file, `${secret}\n`, { flag: 'wx', mode: FILE_MODE })
  return file
}
