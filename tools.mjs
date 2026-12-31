// The two tools a model gets, shared by the MCP server and the `ask` command.
import { openLibrary, passagesOf, search } from './search.mjs'

const LABEL = { reference: 'reference', encyclopedia: 'encyclopedia', community: 'community answers, check against another source', literature: 'literature, not a source of facts' }

/** Pass a `seen` set to skip passages the model was already given; clear it for each new question. */
export function libraryTools(dirs, reader = 'http://127.0.0.1:4321', seen = null) {
  let books
  const library = () => (books?.length ? books : (books = openLibrary(dirs)))
  // A passage keeps its number for the whole session, so [3] always means the same thing.
  const cited = []
  const number = (book, path, i, title, heading) => {
    const source = `${book.id}:${path}#${i}`
    let n = cited.findIndex(c => c.source === source)
    if (n < 0) n = cited.push({ source, title, heading, book: book.title, kind: book.kind, link: book.id.startsWith('wikipedia') ? `${reader}/wiki/${encodeURIComponent(path)}` : '' }) - 1
    return n + 1
  }
  const tools = {
    search_library: {
      description: 'Search the offline library (Wikipedia, textbooks, medical and practical references). Use this before answering any factual question. Returns numbered passages to cite. Search again with different words if they don\'t answer the question.',
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'The key words or question, e.g. "boiling point of water at high altitude"' }, topic: { type: 'string', enum: ['math', 'science', 'medicine', 'practical', 'general', 'literature'], description: 'Optional. Leave out to search everything except literature.' } }, required: ['query'] },
      run: ({ query, topic }) => {
        if (!library().length) return 'The library is not available. Is its drive connected?'
        const hits = search(library(), String(query ?? '').slice(0, 400), { topic: topic || undefined })
        const fresh = hits.filter(p => !seen?.has(`${p.book.id}:${p.path}#${p.i}`))
        for (const p of fresh) seen?.add(`${p.book.id}:${p.path}#${p.i}`)
        if (hits.length && !fresh.length) return 'Nothing new: these words lead to passages you already have. Answer from those, or try different words.'
        if (!hits.length) return 'Nothing found. Try fewer or different words. If the library has no answer, say so.'
        return `${fresh.map(p => `[${number(p.book, p.path, p.i, p.title, p.heading)}] ${p.title}${p.heading ? ` > ${p.heading}` : ''}\nfrom: ${p.book.title} (${LABEL[p.book.kind]})\nsource: ${p.book.id}:${p.path}#${p.i}\n${p.text}`).join('\n\n')}\n\nAnswer only from these passages, citing them by number like [1]. If they don't answer the question, search again or say the library doesn't cover it.`
      },
    },
    read_source: {
      description: 'Read more of a page found with search_library, starting at the passage in its "source" value.',
      inputSchema: { type: 'object', properties: { source: { type: 'string', description: 'The "source" value from a search result' } }, required: ['source'] },
      run: ({ source }) => {
        const m = /^([^:]+):(.+?)(?:#(\d+))?$/.exec(String(source ?? ''))
        const book = m && library().find(b => b.id === m[1])
        if (!book || !book.zim.hasEntryByPath(m[2])) return 'No such source. Copy the "source" value from a search result.'
        const page = passagesOf(book, m[2])
        const from = Number(m[3] ?? 0)
        const part = page.passages.slice(from, from + 5)
        if (!part.length) return 'That is the end of the page.'
        const next = from + part.length < page.passages.length ? `\n\nMore: ${book.id}:${m[2]}#${from + part.length}` : ''
        return `${page.title} (${book.title})\n\n${part.map((p, k) => `[${number(book, m[2], from + k, page.title, p.heading)}] ${p.heading ? `${p.heading}\n` : ''}${p.text}`).join('\n\n')}${next}`
      },
    },
  }
  return { tools, cited, library }
}
