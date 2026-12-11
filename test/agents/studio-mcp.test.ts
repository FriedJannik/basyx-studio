import { readdirSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { InfrastructureAccess, isStudioMcpPermission, resolveTargetRead } from '../../server/lib/agents/mcp-access'

const grant = { targetId: 'target-a', actor: { subject: 'user', sessionId: 'session' } }

describe('Studio MCP infrastructure access', () => {
  it('only treats the Studio-provided MCP as already governed by its own consent controls', () => {
    const toolName = 'mcp__studio-sdk__read_infrastructure'
    const meta = (name: string, source: string) => ({ claudeCode: { toolName, mcpServer: { name, source } } })
    expect(isStudioMcpPermission(meta('studio-sdk', 'dynamic'), 'studio-sdk')).toBe(true)
    expect(isStudioMcpPermission(meta('studio-sdk', 'project'), 'studio-sdk')).toBe(false)
    expect(isStudioMcpPermission(meta('different', 'dynamic'), 'studio-sdk')).toBe(false)
    expect(isStudioMcpPermission(undefined, 'studio-sdk')).toBe(false)
  })

  it('covers every Studio GET route for a live target', () => {
    const directory = new URL('../../server/api/studio/v1/targets/[targetId]/', import.meta.url)
    const paths = readdirSync(directory, { recursive: true, encoding: 'utf8' })
      .filter(path => path.endsWith('.get.ts'))
      .map(path => path.replace(/\\/gu, '/').replace(/(?:^|\/)index\.get\.ts$/u, '').replace(/\.get\.ts$/u, '').replace(/\[[^\]]+\]/gu, 'key'))
    expect(paths.length).toBeGreaterThan(30)
    for (const path of paths) {
      expect(resolveTargetRead('target-a', 'GET', path, {})).toBe('/api/studio/v1/targets/target-a' + (path ? `/${path}` : ''))
    }
  })

  it('uses the originating user session and refuses other infrastructures', async () => {
    const access = new InfrastructureAccess()
    const read = vi.fn(async () => 'result')
    await expect(access.read('target-a', read)).rejects.toThrow('No')
    access.beginTurn(grant)
    await expect(access.read('target-b', read)).rejects.toThrow('No')
    expect(read).not.toHaveBeenCalled()
    await expect(access.read('target-a', read)).resolves.toBe('result')
    expect(read).toHaveBeenCalledWith(grant, expect.any(AbortSignal))
    access.endTurn()
    await expect(access.read('target-a', read)).rejects.toThrow('No')
    access.beginTurn()
    await expect(access.read('target-a', read)).rejects.toThrow('No')
  })

  it('uses a chat grant in later turns, and a one-time grant replaces it only for that turn', async () => {
    const access = new InfrastructureAccess()
    const read = async () => 'result'
    access.setChatGrant(grant)
    access.beginTurn({ ...grant, targetId: 'target-b' })
    await expect(access.read('target-a', read)).rejects.toThrow('No')
    await expect(access.read('target-b', read)).resolves.toBe('result')
    access.endTurn()
    access.beginTurn()
    await expect(access.read('target-a', read)).resolves.toBe('result')
    access.endTurn()
    access.beginTurn(null)
    await expect(access.read('target-a', read)).rejects.toThrow('No')
  })

  it('discards an in-flight result after revocation, even if a new turn already has access', async () => {
    const access = new InfrastructureAccess()
    let finish!: (value: string) => void
    let signal!: AbortSignal
    access.setChatGrant(grant)
    access.beginTurn()
    const read = access.read('target-a', async (_, currentSignal) => {
      signal = currentSignal
      return await new Promise<string>(resolve => {
        finish = resolve
      })
    })
    access.setChatGrant(null)
    expect(signal.aborted).toBe(true)
    access.setChatGrant(grant)
    access.beginTurn()
    finish('private data')
    await expect(read).rejects.toThrow('No')
  })

  it('does not reapply a grant revoked while the agent was starting', async () => {
    const access = new InfrastructureAccess()
    access.setChatGrant(grant)
    const beginTurn = access.prepareTurn(grant)
    access.setChatGrant(null)
    beginTurn()
    await expect(access.read('target-a', async () => 'private data')).rejects.toThrow('No')
  })

  it('resolves existing target reads and never accepts arbitrary URLs, write routes or traversal', () => {
    expect(resolveTargetRead('target-a', 'GET', 'submodels/abc/elements/def/attachment', { at: '2026-01-01' }))
      .toBe('/api/studio/v1/targets/target-a/submodels/abc/elements/def/attachment?at=2026-01-01')
    expect(resolveTargetRead('target-a', 'POST', 'searches', {}))
      .toBe('/api/studio/v1/targets/target-a/searches')
    for (const [method, path] of [
      ['POST', 'submodels'], ['POST', 'submodels/abc/elements/def/invocations'],
      ['GET', 'submodels/../authorization'], ['GET', 'submodels/%2f..%2fother'],
      ['GET', 'https://other.invalid/submodels'], ['GET', 'shells/abc?secret=x'],
      ['GET', String.raw`submodels/abc\..\authorization`], ['GET', 'authorization'],
    ] as const) {
      expect(() => resolveTargetRead('target-a', method, path, {})).toThrow('read operation')
    }
    expect(() => resolveTargetRead('..', 'GET', 'shells', {})).toThrow('read operation')
    expect(() => resolveTargetRead('target-a', 'GET', 'templates/%2e%2E', {})).toThrow('read operation')
    expect(resolveTargetRead('target-a', 'GET', 'templates/bundled%3ANameplate', {}))
      .toBe('/api/studio/v1/targets/target-a/templates/bundled%3ANameplate')
    expect(resolveTargetRead('target-a', 'GET', 'submodels/abc/elements/def/invocations/result.1', {}))
      .toBe('/api/studio/v1/targets/target-a/submodels/abc/elements/def/invocations/result.1')
  })
})
