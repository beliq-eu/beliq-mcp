import { fileURLToPath } from 'node:url'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'

/**
 * How long a tool call waits for the client's roots. A client that declares
 * roots and never answers would otherwise hold the call until the MCP SDK's
 * own 60-second limit, and the folders of BELIQ_DOCUMENT_DIRS with it.
 */
export const ROOTS_TIMEOUT_MS = 10_000

export interface AllowedFolders {
  folders: string[]
  /** Why the client's roots are not in folders, when the client declares roots and listing them failed. */
  rootsError?: string
}

export type DocumentFolders = (signal?: AbortSignal) => Promise<AllowedFolders>

/**
 * The folders a documentPath may name: those of BELIQ_DOCUMENT_DIRS, and the
 * client's roots when the client declares the roots capability. The roots are
 * listed at each call, so a change of the client's workspace counts at once.
 */
export function documentFolders(server: Server, configured: string[]): DocumentFolders {
  return async (signal) => {
    if (!server.getClientCapabilities()?.roots) return { folders: configured }
    try {
      const { roots } = await server.listRoots(undefined, { signal, timeout: ROOTS_TIMEOUT_MS })
      return { folders: [...configured, ...roots.flatMap((root) => localFolder(root.uri))] }
    } catch (err) {
      return { folders: configured, rootsError: (err as Error).message }
    }
  }
}

/** A root is a file:// URI by the MCP specification; any other is skipped. */
function localFolder(uri: string): string[] {
  try {
    return [fileURLToPath(uri)]
  } catch {
    return []
  }
}
