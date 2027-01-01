// Finds passages in offline .zim collections that help answer a question.
// Uses the full-text index each .zim already has, then ranks individual passages.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Archive, Query, Searcher, SuggestionSearcher } from '@openzim/libzim'
import * as cheerio from 'cheerio'

const PASSAGE = 900
const STOP = new Set('a an and are as at be been being but by can could did do does for from get give had has have how i if in into is it its just many me most much my of on or our should so some tell than that the their them there these they this those to too us use used using was we were what when where which who whom whose why will with would you your about after before between during explain describe find name called known'.split(' '))
// Reviewed references first, then Wikipedia, then question-and-answer sites.
const TRUST = { reference: 1.15, encyclopedia: 1.05, community: 0.85, literature: 0.6 }

export const kindOf = (file, topic) =>
  topic === 'literature' || /^(gutenberg|wikisource)/.test(file) ? 'literature'
    : /stackexchange|stackoverflow|mathoverflow/.test(file) ? 'community'
      : /^(wikipedia|wikibooks|wikiversity|wikivoyage|appropedia)/.test(file) ? 'encyclopedia' : 'reference'

/** Opens every finished .zim in the given folders and the folders inside them. */
export function openLibrary(dirs) {
  const books = []
  const visit = (dir, topic, depth) => {
    if (!existsSync(dir)) return
    for (const f of readdirSync(dir).sort()) {
      const full = join(dir, f)
      if (f.startsWith('.')) continue
      if (f.endsWith('.zim')) {
        try {
          const zim = new Archive(full)
          const meta = k => zim.metadataKeys.includes(k) ? zim.getMetadata(k) : ''
          books.push({ id: basename(f, '.zim').replace(/_\d{4}-\d\d\w?$/, ''), title: meta('Title') || f, date: meta('Date'), topic, kind: kindOf(f, topic), zim, searcher: zim.hasFulltextIndex() ? new Searcher(zim) : null, titles: zim.hasTitleIndex() ? new SuggestionSearcher(zim) : null })
        }
        catch (e) { console.error(`Skipped ${f}: ${e.message}`) }
      }
      else if (depth && statSync(full).isDirectory()) visit(full, f, depth - 1)
    }
  }
  for (const d of dirs) {
    const from = books.length
    visit(d, 'general', 1)
    // Text of the PDFs inside these collections, made by index-pdfs.mjs.
    const file = join(d, 'pdf-text.sqlite')
    if (!existsSync(file)) continue
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
    const has = new Set(db.prepare('select distinct book from done').all().map(r => r.book))
    for (const b of books.slice(from)) if (has.has(b.id)) b.pdf = db
  }
  return books
}

const stem = w => w.length > 4 ? w.replace(/(?:ments?|ies|es|s|ing|ed|ly)$/, '') : w
export const words = s => (s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [])
const terms = q => [...new Set(words(q).filter(w => !STOP.has(w)))]

function candidates(book, q, keys, limit) {
  const found = new Map()
  const add = (r, score) => {
    if (/^(Category|Portal|Template|Help|File|Wikipedia|Talk):/.test(r.path)) return
    let item
    try { item = r.entry.getItem(true) } catch { return }
    if (item.mimetype.startsWith('text/html')) found.set(item.path, Math.max(found.get(item.path) ?? 0, score))
  }
  const run = (query, n, weight) => {
    let i = 0
    for (const r of book.searcher.search(new Query(query)).getResults(0, n)) add(r, weight / (1 + i++ * 0.15))
  }
  if (book.searcher) {
    run(keys.join(' '), limit, 1)
    // Every word has to match, so a long question can miss. Try leaving out one word at a time.
    if (keys.length >= 3) for (const k of keys.slice(0, 7)) run(keys.filter(x => x !== k).join(' '), 3, 0.7)
  }
  if (book.titles) {
    for (const t of [keys.join(' '), ...keys.slice(0, -1).map((k, i) => `${k} ${keys[i + 1]}`), ...keys.filter(k => k.length > 3)].slice(0, 9)) {
      let i = 0
      for (const r of book.titles.suggest(t).getResults(0, 2)) add(r, 0.6 / (1 + i++))
    }
  }
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, limit)
}

const PDF = /^pdf-(\d+)$/
/** Whether a path from a search result exists in this collection. */
export const hasPage = (book, path) => PDF.test(path) ? !!book.pdf?.prepare('select 1 from pages where rowid = ? and book = ?').get(Number(PDF.exec(path)[1]), book.id) : book.zim.hasEntryByPath(path)

/** A PDF page and the two after it, as passages. */
function pdfPassages(book, row) {
  const rows = book.pdf.prepare('select rowid, text, title, path, page from pages where rowid between ? and ?').all(row, row + 2)
  const out = []
  for (const r of rows.filter(r => r.path === rows[0].path)) {
    for (let rest = r.text; rest;) {
      let piece = rest
      if (piece.length > PASSAGE) { const cut = rest.lastIndexOf('. ', PASSAGE); piece = rest.slice(0, cut > 300 ? cut + 1 : PASSAGE) }
      rest = rest.slice(piece.length).trim()
      out.push({ heading: `page ${r.page}`, text: piece, row: r.rowid })
    }
  }
  return { title: rows[0].title.replace(/\.\d{1,3}$/, ''), vague: false, passages: out }
}

const pages = new Map()
/** An article as plain passages, each with the heading it sits under. */
export function passagesOf(book, path) {
  if (PDF.test(path)) return pdfPassages(book, Number(PDF.exec(path)[1]))
  const key = `${book.id}:${path}`
  if (pages.has(key)) return pages.get(key)
  const item = book.zim.getEntryByPath(path).getItem(true)
  // LibreTexts pages are empty shells; the text sits beside them as JSON.
  const shell = /^index\/page_(\d+)$/.exec(item.path)
  const content = shell && `content/page_content_${shell[1]}.json`
  const raw = i => i.data.data.toString('utf8')
  const $ = cheerio.load(content && book.zim.hasEntryByPath(content) ? JSON.parse(raw(book.zim.getEntryByPath(content).getItem(true))).htmlBody ?? '' : raw(item))
  $('script,style,noscript,nav,sup.reference,.mw-ref,.reflist,.references,.navbox,.navbar,.hatnote,.mw-editsection,.metadata,.sistersitebox,.toc,#toc,.noprint,.Z3988').remove()
  // Formulas read far better as TeX than as loose symbols.
  $('math').each((_, el) => {
    const tex = $(el).find('annotation[encoding="application/x-tex"]').text() || $(el).attr('alttext')
    if (tex) $(el).replaceWith($('<span>').text(` $${tex.replace(/^\{\\displaystyle ([\s\S]*)\}$/, '$1').trim()}$ `))
  })
  const vague = $('#disambigbox,.dmbox-disambig,.disambigbox,.mw-disambig').length > 0 || /\(disambiguation\)/.test(item.title)
  const clean = s => s.replace(/\s+/g, ' ').trim()
  const title = clean($('#firstHeading, h1').first().text()) || item.title
  const out = []
  let heading = ''
  let skip = false
  let buf = ''
  const flush = () => { if (buf.length > 40) out.push({ heading, text: buf }); buf = '' }
  const push = (t) => {
    for (let rest = t; rest;) {
      let piece = rest
      if (piece.length > PASSAGE) { const cut = rest.lastIndexOf('. ', PASSAGE); piece = rest.slice(0, cut > 300 ? cut + 1 : PASSAGE) }
      rest = rest.slice(piece.length).trim()
      if (buf && buf.length + piece.length > PASSAGE) flush()
      buf += (buf ? '\n' : '') + piece
    }
  }
  $('h1,h2,h3,h4,p,li,tr,dd,dt,pre,blockquote,figcaption').each((_, el) => {
    const tag = el.name
    if (/^h\d$/.test(tag)) { flush(); heading = tag === 'h1' ? '' : clean($(el).text()); skip = /^(references|external links|see also|further reading|notes|citations|bibliography|sources)$/i.test(heading); return }
    if (skip) return
    if ($(el).parents('li,tr,blockquote,dd').length) return
    push(tag === 'tr' ? $(el).children('th,td').toArray().map(c => clean($(c).text())).filter(Boolean).join(': ') : clean($(el).text()))
  })
  flush()
  const page = { title, vague, passages: out }
  pages.set(key, page)
  if (pages.size > 40) pages.delete(pages.keys().next().value)
  return page
}

export function search(books, question, { topic, limit = 5 } = {}) {
  const keys = terms(question)
  if (!keys.length) return []
  const picked = books.filter(b => topic ? b.topic === topic || b.kind === topic : b.kind !== 'literature')
  const pool = []
  for (const book of picked) {
    for (const [path, rank] of candidates(book, question, keys, book.id.startsWith('wikipedia') || picked.length <= 4 ? 10 : 5)) {
      let page
      try { page = passagesOf(book, path) } catch { continue }
      if (page.vague) continue
      const inTitle = new Set(words(page.title).map(stem))
      page.passages.forEach((p, i) => {
        const w = words(`${p.heading} ${p.text}`).map(stem)
        const tf = new Map()
        for (const x of w) tf.set(x, (tf.get(x) ?? 0) + 1)
        pool.push({ book, path, title: page.title, i, rank, ...p, tf, len: w.length, inTitle })
      })
    }
  }
  for (const db of new Set(picked.map(b => b.pdf).filter(Boolean))) {
    const from = new Map(picked.filter(b => b.pdf === db).map(b => [b.id, b]))
    const rows = db.prepare(`select rowid, book from pages where pages match ? and book in (${[...from].map(() => '?').join(',')}) order by bm25(pages, 1, 2) limit 15`).all(keys.map(k => `"${k}"`).join(' OR '), ...from.keys())
    rows.forEach((r, n) => {
      const book = from.get(r.book)
      const page = pdfPassages(book, r.rowid)
      const inTitle = new Set(words(page.title).map(stem))
      page.passages.forEach((p, i) => {
        if (p.row !== r.rowid) return
        const w = words(p.text).map(stem)
        const tf = new Map()
        for (const x of w) tf.set(x, (tf.get(x) ?? 0) + 1)
        pool.push({ book, path: `pdf-${r.rowid}`, title: page.title, i, rank: 1 / (1 + n * 0.15), ...p, tf, len: w.length, inTitle })
      })
    })
  }
  // BM25: rare words count for more, long passages don't win by length.
  const stems = [...new Set(keys.map(stem))]
  const avg = pool.reduce((n, p) => n + p.len, 0) / (pool.length || 1)
  const idf = new Map(stems.map((s) => { const df = pool.filter(p => p.tf.has(s) || p.inTitle.has(s)).length; return [s, Math.log(1 + (pool.length - df + 0.5) / (df + 0.5))] }))
  for (const p of pool) {
    let score = 0
    for (const s of stems) {
      const f = (p.tf.get(s) ?? 0) + (p.inTitle.has(s) ? 1 : 0)
      score += idf.get(s) * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * p.len / avg))
    }
    const titleHit = stems.filter(s => p.inTitle.has(s)).length / Math.max(p.inTitle.size, 1)
    p.score = score * (1 + 0.35 * titleHit + 0.25 * p.rank + (p.i === 0 ? 0.1 : 0)) * (0.4 + 0.6 * stems.filter(s => p.tf.has(s) || p.inTitle.has(s)).length / stems.length) * TRUST[p.book.kind]
    if (/exercise|homework|objectives|problem set/i.test(`${p.title} ${p.heading}`) || /^learning objectives/i.test(p.text)) p.score *= 0.6
  }
  pool.sort((a, b) => b.score - a.score)
  const out = []
  const per = new Map()
  for (const p of pool) {
    const k = `${p.book.id}:${p.path}`
    // Textbooks reuse whole chapters, so skip text that is already in the list.
    const start = p.text.slice(0, 120)
    if ((per.get(k) ?? 0) >= 2 || out.some(o => o.text.startsWith(start))) continue
    per.set(k, (per.get(k) ?? 0) + 1)
    out.push(p)
    if (out.length >= limit) break
  }
  return out
}
