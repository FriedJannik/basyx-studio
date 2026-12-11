import type { StudioMcpOptions } from '../lib/agents/mcp'
import type { InfrastructureGrant } from '../lib/agents/mcp-access'
import type { StudioDeps } from '../lib/deps'
import { randomUUID } from 'node:crypto'
import { useNitroApp, useStorage } from 'nitropack/runtime'
import { parse, stringify } from 'yaml'
import { apiBasePath } from '#shared/contract'
import { StudioMcp } from '../lib/agents/mcp'
import { resolveTargetRead } from '../lib/agents/mcp-access'
import { recordAudit } from '../lib/audit'
import { StudioProblem } from '../lib/problem'
import { desktopSessionId, findSessionById } from '../lib/sessions'
import { studioPath } from '../lib/urls'
import { actorOf } from '../utils/auth'
import { listAppReads, resolveAppRead } from './studio-mcp-apps'

/** In-process fetch keeps the agent on the same authorization path as the desktop UI. */
export function createStudioMcp (studio: StudioDeps, version: string): StudioMcp {
  let documents: Promise<Record<string, string>> | undefined
  async function sessionFor (grant: InfrastructureGrant) {
    const session = grant.actor.sessionId === desktopSessionId ? await findSessionById(studio, desktopSessionId) : undefined
    if (!session || session.subject !== grant.actor.subject) {
      throw new StudioProblem('unauthenticated', 'The Studio user session is no longer available.')
    }
    return session
  }
  const read: StudioMcpOptions['read'] = async ({ grant, conversationId, method, route, operation, body, signal }) => {
    const session = await sessionFor(grant)
    signal.throwIfAborted()
    const headers = new Headers()
    if (process.env.STUDIO_LAUNCH_SECRET) {
      headers.set('x-studio-launch-secret', process.env.STUDIO_LAUNCH_SECRET)
    }
    if (method === 'POST') {
      headers.set('content-type', 'application/json')
      headers.set('origin', new URL(studio.config.publicUrl).origin)
      headers.set('x-csrf-token', session.csrfToken)
    }
    const response = await useNitroApp().localFetch(studioPath(studio.config, route), {
      method, headers, signal, redirect: 'manual',
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    })
    await recordAudit(studio, {
      action: 'agent.data.read',
      outcome: response.ok && !signal.aborted ? 'success' : 'failure',
      requestId: response.headers.get('x-request-id') ?? undefined,
      actorSubject: session.subject,
      targetId: grant.targetId,
      details: { conversationId, operation, status: response.status },
    })
    return response
  }
  return new StudioMcp({
    version,
    nodePath: process.execPath,
    documents: () => documents ??= readDocuments(),
    auditDenial: (conversationId, operation) => recordAudit(studio, {
      action: 'agent.data.read',
      outcome: 'failure',
      details: { conversationId, operation, status: 403 },
    }),
    read,
    appReads: {
      async list (grant) {
        const session = await sessionFor(grant)
        return await listAppReads(studio, grant, actorOf(session, studio.config.adminRole), randomUUID())
      },
      async call (grant, conversationId, appRead, signal) {
        const body = await resolveAppRead(studio, grant, appRead)
        return await read({
          grant, conversationId, signal, method: 'POST', route: `${apiBasePath}/app-calls`, operation: appRead.method, body,
        })
      },
    },
  })
}

async function readDocuments (): Promise<Record<string, string>> {
  const sources = {
    'studio-sdk': 'assets:studio-sdk-docs:README.md',
    'studio-app-kit': 'assets:studio-app-kit-docs:README.md',
    'studio-infrastructure-api': 'assets:studio-http-api:openapi.yaml',
  }
  return Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([name, key]) => {
    const raw = await useStorage().getItemRaw(key)
    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw as ArrayBuffer | undefined)
    if (!text) {
      throw new StudioProblem('not_found', 'Studio SDK documentation is unavailable in this build.')
    }
    return [name, name === 'studio-infrastructure-api' ? readOperationDocs(text) : text]
  })))
}

/** Publish descriptions from the API contract for operations the MCP exposes. */
function readOperationDocs (text: string): string {
  const specification = parse(text) as { paths?: Record<string, Partial<Record<'get' | 'post', unknown>>>, components?: unknown } | null
  const prefix = '/targets/{targetId}'
  const sections = ['# Studio infrastructure read API']
  for (const [path, methods] of Object.entries(specification?.paths ?? {})) {
    if (path !== prefix && !path.startsWith(`${prefix}/`)) {
      continue
    }
    const relative = path.slice(prefix.length).replace(/^\//u, '')
    for (const verb of ['get', 'post'] as const) {
      if (!methods[verb]) {
        continue
      }
      const method = verb === 'get' ? 'GET' : 'POST'
      try {
        resolveTargetRead('reference', method, relative.replace(/\{[^}]+\}/gu, 'key'), {})
      } catch {
        continue
      }
      sections.push(`## ${method} ${relative || '(target)'}\n${stringify(methods[verb])}`)
    }
  }
  if (specification?.components) {
    sections.push(`## Query and response schemas\n${stringify(specification.components)}`)
  }
  return sections.join('\n\n')
}
