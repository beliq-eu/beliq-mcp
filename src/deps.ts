import type { Beliq } from '@beliq/sdk'
import type { DocumentFolders } from './documentFolders.js'

/**
 * The subset of the @beliq/sdk client the tools use. The real `Beliq` satisfies
 * it; tests inject a fake that records its call arguments and returns recorded
 * fixtures, so a handler test exercises real input-mapping and result-shaping
 * rather than a mock returning what it was told.
 */
export type BeliqClient = Pick<Beliq, 'validate' | 'me' | 'parse' | 'generate' | 'convert' | 'livemode'>

export interface ServerDeps {
  client: BeliqClient
  /** The folders a documentPath may name, read at each call. */
  documentFolders: DocumentFolders
}
