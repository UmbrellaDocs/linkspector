import { statSync } from 'fs'
import { readFile } from 'fs/promises'
import { availableParallelism } from 'os'
import path from 'path'
import { extractMarkdownHyperlinks } from './extract-markdown-hyperlinks.js'
import { MarkdownWorkerPool } from './markdown-worker-pool.js'

// Starting threads takes longer than parsing this many bytes on one thread
const MIN_BYTES_FOR_WORKERS = 512 * 1024
const MAX_WORKERS = 4

/**
 * Loads Markdown files, and parses each file once per run: for its own links,
 * and for the anchors that links in other files point to.
 */
class MarkdownFiles {
  /**
   * @param {Object} config - The Linkspector config.
   * @param {string[]} filesToCheck - The files that will be loaded. If they are
   * large enough, they are parsed on several threads.
   */
  constructor(config, filesToCheck = []) {
    this.config = config
    this.files = new Map()

    const workerCount = Math.min(
      MAX_WORKERS,
      availableParallelism(),
      filesToCheck.length
    )
    if (workerCount > 1 && getTotalSize(filesToCheck) > MIN_BYTES_FOR_WORKERS) {
      this.workerPool = new MarkdownWorkerPool(workerCount, config)
    }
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
    return this.workerPool
      ? this.workerPool.extract(text)
      : extractMarkdownHyperlinks(text, this.config)
  }

  async close() {
    await this.workerPool?.close()
  }
}

function getTotalSize(files) {
  return files.reduce(
    (total, file) =>
      total + (statSync(file, { throwIfNoEntry: false })?.size ?? 0),
    0
  )
}

export { MarkdownFiles }
