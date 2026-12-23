import { constants, open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { AllowedFolders } from '../documentFolders.js'
import { BeliqInputError } from './inputError.js'

/** How much of a file is read to decide whether it starts like XML or a PDF. */
const HEAD_BYTES = 1024
/** What the SDK reads as the start of a PDF; it sends every other document as XML. */
const PDF_HEADER = '%PDF-'
/** Windows has no O_NOFOLLOW. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

/**
 * Read the file a tool call names in documentPath. The path is refused before
 * the file is opened unless it is inside one of the allowed folders both as
 * written and with every link resolved, and names a file. The file is refused, and none of it sent, unless it
 * starts like XML or a PDF.
 */
export async function readDocumentFile(documentPath: string, allowed: AllowedFolders): Promise<Buffer> {
  const file = await allowedFile(documentPath, allowed)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- file is inside an allowed folder, with every link resolved; stat opens nothing.
  if (!(await stat(file)).isFile()) throw new BeliqInputError(`documentPath ${documentPath} is not a file.`)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- as above; O_NOFOLLOW refuses a link put in the file's place since the check.
  const handle = await open(file, constants.O_RDONLY | NO_FOLLOW)
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0)
    if (!startsLikeXmlOrPdf(head.subarray(0, bytesRead))) {
      throw new BeliqInputError(
        `documentPath ${documentPath} does not start like an XML document or a PDF, so none of it was sent. Name the invoice file itself.`
      )
    }
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function allowedFile(documentPath: string, allowed: AllowedFolders): Promise<string> {
  const folders = await existingFolders(allowed.folders)
  // Checked on the path alone first, because resolving its links touches the
  // filesystem: on Windows, realpath opens a UNC path, which connects to its host.
  if (!insideAny([...allowed.folders, ...folders], path.resolve(documentPath))) {
    throw outsideFolders(documentPath, undefined, allowed)
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is inside an allowed folder as written; this resolves its links to check them too.
  const file = await realpath(documentPath)
  if (!insideAny(folders, file)) throw outsideFolders(documentPath, file, allowed)
  return file
}

async function existingFolders(folders: string[]): Promise<string[]> {
  const resolved = await Promise.all(
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the folders come from BELIQ_DOCUMENT_DIRS and the client's roots, not from the tool call.
    folders.map((folder) => realpath(folder).catch(() => undefined))
  )
  return resolved.filter((folder): folder is string => folder !== undefined)
}

function insideAny(folders: string[], file: string): boolean {
  return folders.some((folder) => {
    const relative = path.relative(folder, file)
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  })
}

function outsideFolders(documentPath: string, resolved: string | undefined, allowed: AllowedFolders): BeliqInputError {
  const via = resolved && resolved !== path.resolve(documentPath) ? ` (it resolves to ${resolved})` : ''
  const where = allowed.folders.length
    ? `is outside the folders this server may read: ${allowed.folders.join(', ')}. Ask the user to put the file in one of them, or pass the XML as document.`
    : 'cannot be read: this server may read no folder. Pass the XML as document.'
  const roots = allowed.rootsError ? ` The MCP client's roots could not be listed: ${allowed.rootsError}` : ''
  return new BeliqInputError(
    `documentPath ${documentPath}${via} ${where} The user can allow a folder in BELIQ_DOCUMENT_DIRS, or as a root of the MCP client.${roots}`
  )
}

/** XML may open with a byte order mark, UTF-8 or UTF-16, and white space before its first `<`. */
function startsLikeXmlOrPdf(head: Buffer): boolean {
  if (head.toString('latin1', 0, PDF_HEADER.length) === PDF_HEADER) return true
  return /^[\t\n\r ]*</.test(decodeHead(head))
}

function decodeHead(head: Buffer): string {
  const encoding =
    head[0] === 0xfe && head[1] === 0xff ? 'utf-16be' : head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : 'utf-8'
  return new TextDecoder(encoding).decode(head)
}
