#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// Asks a local model a question it has to answer from the offline library.
// Needs a llama.cpp server (or any OpenAI-compatible one) at MODEL_URL.
//   LIBRARY_DIRS=/path node ask.mjs "your question"     or no question, to chat
import { createInterface } from 'node:readline/promises'
import { libraryTools } from './tools.mjs'

const url = `${process.env.MODEL_URL ?? 'http://127.0.0.1:8080'}/v1/chat/completions`
const seen = new Set()
const { tools, cited } = libraryTools((process.env.LIBRARY_DIRS ?? '').split(':').filter(Boolean), process.env.READER_URL, seen)
const specs = Object.entries(tools).map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: t.inputSchema } }))
const color = process.stdout.isTTY
const dim = s => color ? `\x1b[2m${s}\x1b[0m` : s
const SYSTEM = `You answer questions from an offline library. Always call search_library first, even if you think you know. One good search is usually enough; search again only if the passages don't answer the question. Use only what you found, and cite each fact with its passage number, like [1]. Trust references and encyclopedias over community answers. If sources disagree, say so. If the library has no answer, say that plainly and don't guess. Write short, plain text for a terminal. Don't list the sources at the end; that is done for you.`

async function complete(messages, useTools) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages, tools: specs, tool_choice: useTools ? 'auto' : 'none', temperature: 0.2, max_tokens: 3000, stream: true }) })
  if (!res.ok) throw new Error(`The model answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const msg = { role: 'assistant', content: '' }
  const calls = []
  let rest = ''
  const decoder = new TextDecoder()
  for await (const chunk of res.body) {
    rest += decoder.decode(chunk, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data: ') || line.includes('[DONE]')) continue
      const d = JSON.parse(line.slice(6)).choices?.[0]?.delta
      if (d?.content) { process.stdout.write(d.content); msg.content += d.content }
      for (const c of d?.tool_calls ?? []) {
        const call = calls[c.index] ??= { id: c.id, type: 'function', function: { name: '', arguments: '' } }
        call.function.name += c.function?.name ?? ''
        call.function.arguments += c.function?.arguments ?? ''
      }
    }
  }
  if (calls.length) msg.tool_calls = calls
  return msg
}

async function answer(messages) {
  seen.clear()
  for (let turn = 0; ; turn++) {
    const msg = await complete(messages, turn < 5)
    messages.push(msg)
    if (!msg.tool_calls) {
      const used = [...new Set([...msg.content.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)].flatMap(m => m[1].split(',').map(Number)))].filter(n => cited[n - 1]).sort((a, b) => a - b)
      console.log(used.length ? `\n\nSources` : `\n\n${dim('No sources cited, so treat this with caution.')}`)
      for (const n of used) { const c = cited[n - 1]; console.log(`[${n}] ${c.title}${c.heading ? ` > ${c.heading}` : ''}, ${c.book}${c.kind === 'community' ? ' (community answer)' : ''}${c.link ? `\n    ${dim(c.link)}` : ''}`) }
      return
    }
    for (const [i, c] of msg.tool_calls.entries()) {
      // Every search adds about 20 seconds of reading, and extra ones mostly overlap.
      if (i >= 2) { messages.push({ role: 'tool', tool_call_id: c.id, content: 'Skipped. Read the other results first; search again only if they fall short.' }); continue }
      let args = {}
      try { args = JSON.parse(c.function.arguments) } catch {}
      console.log(dim(c.function.name === 'read_source' ? `Reading ${String(args.source).split(':').slice(1).join(':').split('#')[0].replace(/_/g, ' ')}` : `Searching: ${args.query}`))
      let content
      try { content = tools[c.function.name]?.run(args) ?? 'No such tool.' } catch (e) { content = `Search failed: ${e.message}` }
      messages.push({ role: 'tool', tool_call_id: c.id, content })
    }
  }
}

const start = () => [{ role: 'system', content: SYSTEM }]
const question = process.argv.slice(2).join(' ').trim()
if (question) await answer([...start(), { role: 'user', content: question }])
else {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  rl.on('close', () => process.exit(0))
  let messages = start()
  console.log(dim('Ask anything. Type "new" to start over, or press Ctrl+C to quit.'))
  for (;;) {
    const q = (await rl.question('\n> ')).trim()
    if (!q) continue
    if (q === 'new') { messages = start(); continue }
    // Old search results fill the model's memory quickly; the answers are enough to follow on from.
    messages = messages.filter(m => m.role !== 'tool' && !m.tool_calls)
    messages.push({ role: 'user', content: q })
    await answer(messages)
  }
}
