import type { Actor } from '../deps'
import { apiBasePath } from '#shared/contract'
import { StudioProblem } from '../problem'

/** Claude identifies Studio's session-provided server separately from configured servers. */
export function isStudioMcpPermission (metadata: unknown, serverName: string): boolean {
  const meta = metadata as { claudeCode?: { toolName?: unknown, mcpServer?: { name?: unknown, source?: unknown } } } | undefined
  const tool = meta?.claudeCode
  return tool?.mcpServer?.source === 'dynamic' && tool.mcpServer.name === serverName
    && typeof tool.toolName === 'string' && tool.toolName.startsWith(`mcp__${serverName}__`)
}

export interface InfrastructureGrant {
  targetId: string
  actor: Pick<Actor, 'subject' | 'sessionId'>
}

export class InfrastructureAccess {
  #revision = 0
  #chatGrant: InfrastructureGrant | null = null
  #turn: { grant: InfrastructureGrant, controller: AbortController } | null = null

  get targetId (): string | null {
    return this.#turn?.grant.targetId ?? null
  }

  get chatGrant (): InfrastructureGrant | null {
    return this.#chatGrant
  }

  get revision (): number {
    return this.#revision
  }

  setChatGrant (grant: InfrastructureGrant | null): void {
    this.#revision++
    this.endTurn()
    this.#chatGrant = grant
  }

  prepareTurn (grant: InfrastructureGrant | null): () => void {
    const revision = this.#revision
    return () => this.beginTurn(revision === this.#revision ? grant : null)
  }

  beginTurn (grant = this.#chatGrant): void {
    this.endTurn()
    if (grant) {
      this.#turn = { grant, controller: new AbortController() }
    }
  }

  endTurn (): void {
    const turn = this.#turn
    this.#turn = null
    turn?.controller.abort()
  }

  async read<T> (targetId: string, operation: (grant: InfrastructureGrant, signal: AbortSignal) => Promise<T>): Promise<T> {
    const turn = this.#turn
    if (!turn || turn.grant.targetId !== targetId) {
      throw new StudioProblem('forbidden', 'No active read access to this infrastructure.')
    }
    const result = await operation(turn.grant, turn.controller.signal)
    if (this.#turn !== turn) {
      throw new StudioProblem('forbidden', 'No longer authorized to read this infrastructure.')
    }
    return result
  }
}

// Resource keys used by Studio are base64url. Collection/operation names are
// literal; every permitted path remains inside its granted target.
const key = String.raw`[\w-]+`
const invocationHandle = String.raw`[\w.~-]+`
const templateKey = String.raw`(?:[\w.!'()*~-]|%[\da-fA-F]{2})+`
const item = '(?:/rights|/access(?:/invitations)?)?'
const readPaths = [
  'shells',
  `shells/${key}${item}`,
  `shells/${key}/(?:submodel-refs|thumbnail|export)`,
  'submodels',
  `submodels/${key}${item}`,
  `submodels/${key}/(?:shells|elements)`,
  `submodels/${key}/elements/${key}${item}`,
  `submodels/${key}/elements/${key}/(?:attachment|external-file|invocations/${invocationHandle})`,
  'concept-descriptions',
  `concept-descriptions/${key}${item}`,
  `concept-descriptions/${key}/usages`,
  'changes',
  'lookup',
  'templates',
  `templates/${templateKey}`,
]
const readGet = new RegExp(`^(?:${readPaths.join('|')})?$`, 'u')
const targetKey = new RegExp(`^${key}$`, 'u')
const readPost = new Set(['searches', 'submodel-owners', 'shell-availability', 'validations'])

export function resolveTargetRead (targetId: string, method: 'GET' | 'POST', path: string, query: Record<string, string>): string {
  const valid = method === 'POST' ? readPost.has(path) : method === 'GET' && readGet.test(path)
  const dotSegment = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/iu
  if (!targetKey.test(targetId) || !valid || /\s/u.test(targetId + path) || dotSegment.test(path)) {
    throw new StudioProblem('invalid_request', 'Choose a supported Studio infrastructure read operation.')
  }
  const parameters = new URLSearchParams(query)
  return `${apiBasePath}/targets/${targetId}${path ? `/${path}` : ''}${parameters.size > 0 ? `?${parameters}` : ''}`
}
