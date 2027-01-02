import { readFile } from 'fs/promises'
import path from 'path'
import { extractMarkdownHyperlinks } from './extract-markdown-hyperlinks.js'
import { parseAsciiDocContent } from './extract-asciidoc-comprehensive.js'

/**
 * Loads Markdown files, and parses each file once per run: for its own links,
 * and for the anchors that links in other files point to.
 */
class MarkdownFiles {
  /**
   * @param {Object} config - The Linkspector config.
   */
  constructor(config) {
    this.config = config
    this.files = new Map()
  }

  /**
   * @param {string} filePath - The file to load.
   * @returns {Promise<Object>} The result of extractMarkdownHyperlinks.
   */
  load(filePath) {
    const key = path.resolve(filePath)
    if (!this.files.has(key)) {
      this.files.set(key, this.parse(key))
    }
    return this.files.get(key)
  }

  async parse(filePath) {
    const content = await readFile(filePath, 'utf8')
    const ext = path.extname(filePath).substring(1).toLowerCase()
    if (['asciidoc', 'adoc', 'asc'].includes(ext)) {
      const parsed = parseAsciiDocContent(content, filePath)
      return {
        anchors: new Set(parsed.anchors.map((a) => a.id)),
      }
    }
    return extractMarkdownHyperlinks(content, this.config)
  }
}

export { MarkdownFiles }
