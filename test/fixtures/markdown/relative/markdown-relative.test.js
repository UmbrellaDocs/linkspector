import { expect, test } from 'vitest'
import path from 'path'
import { linkspector } from './linkspector.js'

let cmd = {
  json: true,
}

test('linkspector should check relative links in Markdown file', async () => {
  let results = []

  for await (const item of linkspector(
    './test/fixtures/markdown/relative/.relativeTest.yml',
    cmd
  )) {
    if (item.type === 'meta') continue
    const { file, result } = item
    for (const linkStatusObj of result) {
      results.push({
        file,
        link: linkStatusObj.link,
        status: linkStatusObj.status,
      })
    }
  }

  const dir = path.join('test', 'fixtures', 'markdown', 'relative')
  const relative1 = path.join(dir, 'relative1.md')
  const relative2 = path.join(dir, 'relative2.md')
  expect(results).toHaveLength(8)
  expect(results).toEqual(
    expect.arrayContaining([
      {
        file: relative1,
        link: '#relative-1-heading-level-two',
        status: 'alive',
      },
      {
        file: relative1,
        link: 'relative2.md#custom-id-level-two',
        status: 'alive',
      },
      {
        file: relative1,
        link: 'relative2.md#custom-id-level-three',
        status: 'alive',
      },
      {
        file: relative1,
        link: 'relative3.md#relative-3-heading-level-one',
        status: 'error',
      },
      { file: relative1, link: '#broken-section', status: 'error' },
      {
        file: relative2,
        link: 'relative1.md#relative-1-heading-level-one',
        status: 'alive',
      },
      {
        file: relative2,
        link: 'relative1.md#relative-1-heading-level-two',
        status: 'alive',
      },
      {
        file: relative2,
        link: 'relative1.md#relative-1-heading-level-three',
        status: 'alive',
      },
    ])
  )
})
