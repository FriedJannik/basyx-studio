import type { AppRead } from '../lib/agents/mcp'
import type { InfrastructureGrant } from '../lib/agents/mcp-access'
import type { Actor, StudioDeps } from '../lib/deps'
import type { InfrastructureRecord } from '../lib/infrastructures'
import { connectionCallParamsSchema } from '#shared/contract'
import { authorizeAppCall } from '../lib/apps/calls'
import { installationConnections } from '../lib/apps/connections'
import { listActiveInstallations } from '../lib/apps/store'
import { boundConnection } from '../lib/connections/http'
import { getInfrastructure } from '../lib/infrastructures'
import { StudioProblem } from '../lib/problem'
import { openTargetFor } from '../utils/target'

const readMethods = new Set(['GET', 'HEAD'])

async function readers (studio: StudioDeps, record: InfrastructureRecord, installationId?: string) {
  const installations = (await listActiveInstallations(studio)).filter(installation => installationId === undefined || installation.id === installationId)
  const found = await Promise.all(installations.map(async installation => {
    const methods = new Set((['studio.timeseries.read', 'studio.connections.call'] as const).filter(method => {
      try {
        authorizeAppCall(installation, method, 'host', studio.config.apps.trustStore)
        return true
      } catch {
        return false
      }
    }))
    const http = methods.has('studio.connections.call')
      ? (await installationConnections(studio, installation))
          .filter(connection => boundConnection(record, installation.appId, connection.id))
          .map(connection => ({ ...connection, operations: connection.operations.filter(operation => readMethods.has(operation.method.toUpperCase())) }))
          .filter(connection => connection.operations.length > 0)
      : []
    return {
      installationId: installation.id,
      appId: installation.appId,
      digest: installation.digest,
      timeSeries: methods.has('studio.timeseries.read'),
      http,
    }
  }))
  return found.filter(reader => reader.timeSeries || reader.http.length > 0)
}

export async function listAppReads (studio: StudioDeps, grant: InfrastructureGrant, actor: Actor, requestId: string) {
  await openTargetFor({ actor, targetId: grant.targetId, requestId, operation: 'agent.data.app-list', read: true })
  return await readers(studio, await getInfrastructure(studio, grant.targetId))
}

export async function resolveAppRead (studio: StudioDeps, grant: InfrastructureGrant, input: AppRead) {
  const [reader] = await readers(studio, await getInfrastructure(studio, grant.targetId), input.installationId)
  const parameters = connectionCallParamsSchema.safeParse(input.params)
  const permitted = input.method === 'studio.timeseries.read'
    ? reader?.timeSeries
    : parameters.success && reader?.http.some(connection => connection.id === parameters.data.connection
      && connection.operations.some(operation => operation.operationId === parameters.data.operation))
  if (!reader || !permitted) {
    throw new StudioProblem('forbidden', 'Select a read operation of an installed app bound to this infrastructure.')
  }
  return { ...input, targetId: grant.targetId, digest: reader.digest, mode: 'view' }
}
