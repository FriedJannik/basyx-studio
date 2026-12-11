import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { expect, it, vi } from 'vitest'
import { StudioMcp } from '../../server/lib/agents/mcp'
import { InfrastructureAccess } from '../../server/lib/agents/mcp-access'

it('serves SDK tools and the explicitly granted Studio data over ACP-compatible stdio', async () => {
  const grant = { targetId: 'target-a', actor: { subject: 'desktop', sessionId: 'session' } }
  const access = new InfrastructureAccess()
  const read = vi.fn(async () => Response.json({ serial: '123' }))
  const studio = new StudioMcp({
    version: '0.3.0',
    nodePath: process.execPath,
    documents: async () => ({ sdk: '# Studio SDK\nUse createTestStudio for tests.' }),
    read,
  })
  const connection = await studio.connect('chat', access)
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(new StdioClientTransport({
      command: connection.config.command,
      args: connection.config.args,
      env: Object.fromEntries(connection.config.env.map(({ name, value }) => [name, value])),
    }))
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('read_infrastructure')
    const docs = await client.callTool({ name: 'search_docs', arguments: { query: 'createTestStudio' } })
    expect(docs.content).toEqual([expect.objectContaining({ text: expect.stringContaining('Studio SDK') })])
    const call = (targetId: string) => client.callTool({ name: 'read_infrastructure', arguments: { targetId, path: 'shells' } })
    expect((await call('target-a')).isError).toBe(true)
    access.beginTurn(grant)
    expect((await call('target-b')).isError).toBe(true)
    expect(read).not.toHaveBeenCalled()
    const result = await call('target-a')
    expect(result.isError).toBeFalsy()
    expect(result.content).toEqual([expect.objectContaining({ text: expect.stringContaining('serial') })])
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ grant, route: '/api/studio/v1/targets/target-a/shells' }))
    access.endTurn()
    expect((await call('target-a')).isError).toBe(true)
  } finally {
    await client.close()
    connection.close()
    studio.close()
  }
})
