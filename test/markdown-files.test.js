import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkFileExistence } from '../lib/check-file-links.js'
import { extractMarkdownHyperlinks } from '../lib/extract-markdown-hyperlinks.js'
import { MarkdownFiles } from '../lib/markdown-files.js'
import { MarkdownWorkerPool } from '../lib/markdown-worker-pool.js'
import { linkspector } from '../linkspector.js'

let dir

beforeAll(() => {
  // Linkspector only checks files in the working directory
  dir = mkdtempSync(path.join(import.meta.dirname, 'tmp-'))
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('MarkdownFiles', () => {
  it('should parse a file once', async () => {
    const file = path.join(dir, 'once.md')
    writeFileSync(file, '# Title\n\n[a](b.md)\n')
    const markdownFiles = new MarkdownFiles({})
    expect(await markdownFiles.load(file)).toBe(await markdownFiles.load(file))
  })

  it('should find anchors in a file with an empty heading', async () => {
    const file = path.join(dir, 'anchors.md')
    writeFileSync(
      file,
      '#\n\n# Same\n\n# Same\n\n# Custom {#my-id}\n\n<a name="old"></a>\n'
    )
    const markdownFiles = new MarkdownFiles({})
    const check = async (url) =>
      (await checkFileExistence({ url }, file, markdownFiles)).status

    for (const anchor of ['same', 'same-1', 'my-id', 'old']) {
      expect(await check(`#${anchor}`)).toBe('alive')
    }
    expect(await check('#same-2')).toBe('error')
  })
})

describe('MarkdownWorkerPool', () => {
  const config = {
    ignorePatterns: [{ pattern: 'skip' }],
    baseUrl: 'https://example.com',
  }
  const texts = Array.from(
    { length: 20 },
    (_, i) =>
      `# Heading ${i}\n\n[a](/page-${i}) [b](skip) ![c](#heading-${i})\n`
  )
  const expected = texts.map((text) => extractMarkdownHyperlinks(text, config))
  // Only plain data can be compared after it has been sent between threads
  const toPlain = (results) =>
    results.map(({ anchors, ...rest }) =>
      JSON.parse(JSON.stringify({ ...rest, anchors: [...anchors] }))
    )

  it('should give the same results as parsing on the current thread', async () => {
    const pool = new MarkdownWorkerPool(2, config)
    expect(pool.workers.size).toBe(2)
    const results = await Promise.all(texts.map((text) => pool.extract(text)))
    await pool.close()
    expect(toPlain(results)).toEqual(toPlain(expected))
  })

  it('should finish on the current thread when the workers stop', async () => {
    const pool = new MarkdownWorkerPool(2, config)
    const results = Promise.all(texts.map((text) => pool.extract(text)))
    await Promise.all([...pool.workers.keys()].map((w) => w.terminate()))
    expect(toPlain(await results)).toEqual(toPlain(expected))
    expect(pool.workers.size).toBe(0)
  })
})

describe('linkspector', () => {
  it('should yield files in order when a file is slower than the others', async () => {
    const files = Array.from({ length: 30 }, (_, i) =>
      path.join(dir, `file-${String(i).padStart(2, '0')}.md`)
    )
    files.forEach((file, i) => {
      // Large enough in total to use worker threads
      const text = '# Heading\n\nSome *text* here.\n\n'.repeat(
        i === 0 ? 20000 : 1
      )
      writeFileSync(file, `${text}\n[link](file-00.md#heading)\n`)
    })
    const configFile = path.join(dir, 'config.yml')
    writeFileSync(configFile, JSON.stringify({ files }))

    const results = []
    for await (const item of linkspector(configFile, { json: true })) {
      if (item.type === 'file') results.push(item)
    }

    const checked = results.map(({ file }) => path.basename(file))
    expect(checked).toHaveLength(30)
    expect(checked).toEqual([...checked].sort())
    expect(
      results.flatMap(({ result }) => result.map((r) => r.status))
    ).toEqual(Array(30).fill('alive'))
  })
})
