import { expect, test } from 'vitest'
import { linkspector } from './linkspector.js'

const cmd = {
  json: true,
}

test('linkspector should detect missing relative links, images, and cross-references in AsciiDoc files', async () => {
  const results = []

  for await (const item of linkspector(
    './test/fixtures/asciidoc/missing-links/missingLinksTest.yml',
    cmd
  )) {
    if (item.type === 'meta') continue
    for (const linkStatusObj of item.result) {
      results.push({
        file: item.file,
        link: linkStatusObj.link,
        status: linkStatusObj.status,
        status_code: linkStatusObj.status_code,
        line_number: linkStatusObj.line_number,
        error_message: linkStatusObj.error_message,
      })
    }
  }

  const byLink = new Map(results.map((r) => [r.link, r]))

  // Relative file links via link:...[]
  expect(byLink.get('nested/nested-missing.asciidoc')?.status).toBe('error')
  expect(byLink.get('existing.asciidoc')?.status).toBe('alive')

  // Image macros via image::...[] and image:...[]
  expect(byLink.get('test-missing.png')?.status).toBe('error')
  expect(byLink.get('inline-missing.png')?.status).toBe('error')

  // Internal cross-references via <<...>> and xref:...[]
  expect(byLink.get('#test-missing.png')?.status).toBe('alive')
  expect(byLink.get('#test-missing-missing.png')?.status).toBe('error')
  expect(byLink.get('#missing-xref')?.status).toBe('error')

  // External AsciiDoc cross-references via <<file.asciidoc#anchor>>
  expect(byLink.get('existing.asciidoc#valid-anchor')?.status).toBe('alive')
  expect(byLink.get('existing.asciidoc#missing-anchor')?.status).toBe('error')
})
