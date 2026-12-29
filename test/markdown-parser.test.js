import { readdirSync, readFileSync } from 'fs'
import path from 'path'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { describe, expect, it } from 'vitest'
import { getAnchors } from '../lib/get-anchors.js'
import { getDisabledLines } from '../lib/get-disabled-lines.js'
import { parseMarkdown } from '../lib/markdown-parser.js'

const root = path.join(import.meta.dirname, '..')

const remark = (text) => unified().use(remarkParse).use(remarkGfm).parse(text)

// Everything that Linkspector uses from a tree
function summarize(tree, text) {
  const links = []
  let headings = 0
  visit(tree, (node) => {
    if (['link', 'image', 'definition'].includes(node.type)) {
      const { start, end } = node.position ?? {}
      links.push({
        type: node.type,
        url: node.url,
        title: node.title ?? null,
        start: start && `${start.line}:${start.column}`,
        end: end && `${end.line}:${end.column}`,
        offsets: start && [start.offset, end.offset],
      })
    } else if (node.type === 'heading') {
      headings++
    }
  })
  const { isDisabled } = getDisabledLines(tree, text)
  return {
    links,
    headings,
    anchors: [...getAnchors(tree)],
    disabledLines: text
      .split('\n')
      .map((_, i) => i + 1)
      .filter(isDisabled),
  }
}

function expectSameAsRemark(text) {
  expect(summarize(parseMarkdown(text), text)).toEqual(
    summarize(remark(text), text)
  )
}

describe('parseMarkdown', () => {
  it.each([
    ['inline links', '[a](b.md) [c](<d e> "title") [f]( /g )\n'],
    ['images', '![a](b.png "t") [![c *d*](e.png)](f.md)\n'],
    ['escapes and entities', '[a\\]b](c\\_d) [e](f?g&amp;h) [i](/j%20k)\n'],
    ['a link on two lines', 'text [a\nb](c\n"d") [e](f)\n'],
    ['code', '`[a](b)` ``[c](d)``\n\n```\n[e](f)\n```\n\n    [g](h)\n'],
    [
      'definitions',
      '[a][x] [x] [x][] ![b][y] [none]\n\n[x]: /x "t"\n[y]:\n  <y z>\n',
    ],
    ['unused definitions', '[a]: /b\n[A]: /c\n\n> [d]: /e\n> text\n'],
    ['a definition without a newline', 'text\n\n[a]: /b'],
    ['autolinks', '<https://a.com/b> <c@d.com> <ftp://e.com>\n'],
    ['bare URLs', 'https://a.com/b, (http://c.com/d_(e)). www.f.com/g?h=1&i\n'],
    ['bare email addresses', 'a@b.com. mail c.d@e.org! f@g\n'],
    ['addresses in brackets', '[a@b.com] {https://c.com} "https://d.com"\n'],
    ['bare URLs next to brackets', '* Atom[http://a.com/b]\n'],
    ['schemes in uppercase', 'HTTPS://a.com/b (HtTp://c.com) FTP://d.com\n'],
    [
      'the same in a heading or a link',
      '# HTTPS://a.com\n\n[b](HTTPS://c.com)\n',
    ],
    ['bare URLs of other types', 'ftp://a.com/b ssh://c.com/d e://f\n'],
    ['the same in a heading', '# ftp://a.com/b ssh://c.com/d\n'],
    ['wide characters', 'é中😀 [a](b) 😀 https://c.com/é ![😀](d)\n'],
    [
      'lists and quotes',
      '- [a](b)\n  1. > [c](d)\n     > [e](f)\n- [ ] [g](h)\n',
    ],
    ['tables', '| a | [b](c) |\n|---|---|\n| d\\|e | https://f.com/g |\n'],
    ['strikethrough', '~~[a](b)~~ ~[c](d)~\n'],
    ['footnotes', 'a[^1] b[^c]\n\n[^1]: [d](e)\n[^c]: f\n\n    [g]: /h\n'],
    ['HTML', '<div id="a">\n[b](c)\n\n[d](e)\n</div>\n\n<a name="f"></a> g\n'],
    [
      'headings',
      '# *a* `b` ![c](d) [e](f)\n\ng\nh\n===\n\n## <b>i</b> &amp; j\n',
    ],
    ['heading IDs', '# a {#b}\n\n# <a name="c"></a>d\n\n# a\n\n# a\n\n#\n'],
    ['front matter', '---\ntitle: a\n---\n\n[b](c)\n'],
    ['Windows line endings', '# a\r\n\r\n[b](c)\r\n\r\n[d]: e\r\n'],
    ['old Mac line endings', '# a\r\r[b](c)\r'],
    ['tabs', '-\t[a](b)\n\t[c](d)\n'],
    ['a byte order mark', '\ufeff[a](b)\n'],
    ['a null character', '\0[a](b)\n'],
    ['nothing', ''],
    [
      'comments that turn checking off',
      '<!-- linkspector-disable -->\n[a](b)\n<!-- linkspector-enable -->\n\n' +
        '[c](d) <!-- linkspector-disable-line -->\n\n' +
        '<!-- linkspector-disable-next-line -->\n[e](f)\n',
    ],
  ])('should give the same result as remark for %s', (_, text) => {
    expectSameAsRemark(text)
  })

  it('should give the same result as remark for the files in this repository', () => {
    const files = [root, path.join(root, 'test', 'fixtures')].flatMap((dir) =>
      readdirSync(dir, { recursive: dir !== root })
        .filter((file) => file.endsWith('.md'))
        .map((file) => path.join(dir, file))
    )
    expect(files.length).toBeGreaterThan(10)
    for (const file of files) {
      expectSameAsRemark(readFileSync(file, 'utf8'))
    }
  })

  // remark finds an email address here
  it.each(['ssh://git@a.com/b\n', '# git+ssh://git@a.com/b\n'])(
    'should not find an email address in %j',
    (text) => {
      const { links, anchors } = summarize(parseMarkdown(text), text)
      expect(links).toEqual([])
      expect(anchors).toEqual(text.startsWith('#') ? ['gitsshgitacomb'] : [])
    }
  )

  // Comrak follows GitHub here
  it('should keep brackets in bare URLs', () => {
    const [link] = parseMarkdown('https://example.com/[a]\n').children
    expect(link.url).toBe('https://example.com/[a]')
  })

  it('should leave out table cells that have no column', () => {
    const text = '| a |\n|---|\n| [b](c) | [d](e) |\n'
    expect(summarize(parseMarkdown(text), text).links).toMatchObject([
      { url: 'c' },
    ])
  })

  it('should keep the text in links', () => {
    const text = '[Mail *us* `now`](mailto:a@b.com) https://c.com\n'
    const getText = (node) =>
      node.children ? node.children.map(getText) : node.value
    const getLinks = (tree) => {
      const links = []
      visit(tree, 'link', (node) => {
        links.push(getText(node))
      })
      return links
    }
    const links = getLinks(parseMarkdown(text))
    expect(links).toEqual([['Mail ', ['us'], ' ', 'now'], ['https://c.com']])
    expect(links).toEqual(getLinks(remark(text)))
  })

  // This takes much longer than the limit if each position is counted from the
  // start of the line
  it.each([
    ['links', '', '[a](b) ', 100000],
    ['images in links', '', '[![a](b)](c) ', 100000],
    ['links in a heading', '# ', '[é😀](b) ', 1000],
  ])(
    'should find the position of %s on a long line',
    (_, start, link, count) => {
      const links = []
      visit(parseMarkdown(start + link.repeat(count)), 'link', (node) => {
        links.push(node.position.start.column)
      })
      expect(links).toEqual(
        Array.from(
          { length: count },
          (_, i) => start.length + i * link.length + 1
        )
      )
    },
    10000
  )

  it('should work after a document that is nested too deeply', () => {
    const deep = `# ${'*'.repeat(20000)}a${'*'.repeat(20000)}\n`
    expect(() => parseMarkdown(deep)).toThrow()
    expect(parseMarkdown('[a](b)\n').children).toHaveLength(1)
  })
})
