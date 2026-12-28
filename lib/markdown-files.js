import { readFile } from 'fs/promises'
import path from 'path'
import { extractMarkdownHyperlinks } from './extract-markdown-hyperlinks.js'

/**
 * Loads Markdown files, and parses each file once per run: for its own links,
 * and for the anchors that links in other files point to.
 */
class MarkdownFiles {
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
    const text = await readFile(filePath, 'utf8')
    return extractMarkdownHyperlinks(text, this.config)
  }
}

export { MarkdownFiles }
