#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// An MCP server that lets a local model search the offline library and cite it.
// It only reads .zim files, and never goes online.
//   LIBRARY_DIRS=/path/one:/path/two node library.mjs
import { createInterface } from 'node:readline'
import { libraryTools } from './tools.mjs'

const { tools } = libraryTools((process.env.LIBRARY_DIRS ?? '').split(':').filter(Boolean), process.env.READER_URL)

const reply = m => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const { id, method, params } = msg
  if (id === undefined) return
  if (method === 'initialize') return reply({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'library', version: '1.0.0' } } })
  if (method === 'ping') return reply({ id, result: {} })
  if (method === 'tools/list') return reply({ id, result: { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) } })
  if (method === 'tools/call') {
    const tool = tools[params?.name]
    if (!tool) return reply({ id, error: { code: -32602, message: `Unknown tool ${params?.name}` } })
    try { return reply({ id, result: { content: [{ type: 'text', text: tool.run(params.arguments ?? {}) }] } }) }
    catch (e) { return reply({ id, result: { isError: true, content: [{ type: 'text', text: `Search failed: ${e.message}` }] } }) }
  }
  reply({ id, error: { code: -32601, message: `Unknown method ${method}` } })
})
