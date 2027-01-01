#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// Some collections keep their books as PDFs, which a .zim's own search doesn't cover.
// This extracts their text, page by page, into pdf-text.sqlite next to the collections.
// Needs pdftotext (macOS: brew install poppler). Run it again after adding collections.
//   LIBRARY_DIRS=/path/to/library node index-pdfs.mjs
import { execFile } from 'node:child_process'
import { basename } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openLibrary } from './search.mjs'

const toText = data => new Promise((resolve, reject) => {
  const p = execFile('pdftotext', ['-q', '-enc', 'UTF-8', '-', '-'], { maxBuffer: 1 << 28, timeout: 120_000 }, (e, out) => e && !out ? reject(e) : resolve(out))
  p.stdin.on('error', () => {})
  p.stdin.end(data)
})
/** Kiwix's guide collections name their files "Water (5).pdf" and list the real titles in database.js. */
function namesIn(book) {
  const names = new Map()
  if (!book.zim.hasEntryByPath('database.js')) return names
  const str = `'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"`
  for (const line of book.zim.getEntryByPath('database.js').getItem(true).data.data.toString('utf8').split('\n')) {
    const title = new RegExp(`'ti':\\s*(?:${str})`).exec(line)
    const file = new RegExp(`'fp':\\s*\\[(?:${str})`).exec(line)
    if (title && file) names.set(`files/${file[1] ?? file[2]}`, (title[1] ?? title[2]).replace(/\\(.)/g, '$1'))
  }
  return names
}
const titleOf = (item, names) => {
  if (names.get(item.path)) return names.get(item.path)
  const name = decodeURIComponent(basename(item.path)).replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim()
  return item.title && !/\.pdf$|\//i.test(item.title) ? item.title : name
}

for (const dir of (process.env.LIBRARY_DIRS ?? '').split(':').filter(Boolean)) {
  const books = openLibrary([dir]).filter(b => b.zim.metadataKeys.includes('Counter') && /application\/pdf=/.test(b.zim.getMetadata('Counter')) && !b.id.startsWith('wikipedia'))
  if (!books.length) continue
  const db = new DatabaseSync(`${dir}/pdf-text.sqlite`, { timeout: 30_000 })
  db.exec('create virtual table if not exists pages using fts5(text, title, book unindexed, path unindexed, page unindexed, tokenize="porter unicode61"); create table if not exists done(book text, path text, pages int, primary key(book, path))')
  const isDone = db.prepare('select 1 from done where book = ? and path = ?')
  const add = db.prepare('insert into pages(text, title, book, path, page) values (?, ?, ?, ?, ?)')
  const finish = db.prepare('insert into done values (?, ?, ?)')
  for (const book of books) {
    const pdfs = []
    for (const e of book.zim.iterByPath()) if (!e.isRedirect && e.item.mimetype === 'application/pdf' && !isDone.get(book.id, e.path)) pdfs.push(e.item)
    let pages = 0
    const empty = []
    const names = namesIn(book)
    const work = async () => {
      for (let item; (item = pdfs.shift());) {
        let text = ''
        try { text = await toText(item.data.data) } catch (e) { console.error(`  Couldn't read ${item.path}: ${e.message.slice(0, 80)}`) }
        const list = text.split('\f').map(t => t.replace(/-\n(?=\p{Ll})/gu, '').replace(/\s+/g, ' ').trim())
        const good = list.filter(t => t.length > 60).length
        if (!good) empty.push(titleOf(item, names))
        db.exec('begin')
        list.forEach((t, i) => { if (t.length > 60) add.run(t, titleOf(item, names), book.id, item.path, i + 1) })
        finish.run(book.id, item.path, good)
        db.exec('commit')
        pages += good
      }
    }
    const total = pdfs.length
    await Promise.all([work(), work(), work()])
    console.log(`${book.title}: ${total} new PDFs, ${pages} pages${empty.length ? `\n  No text inside (probably scans): ${empty.join('; ')}` : ''}`)
  }
  db.close()
}
