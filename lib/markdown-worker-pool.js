import { Worker } from 'worker_threads'
import { extractMarkdownHyperlinks } from './extract-markdown-hyperlinks.js'

/**
 * Parses Markdown on several threads. If the threads can't be used, for
 * example in a standalone binary, it parses on the current thread instead.
 */
class MarkdownWorkerPool {
  constructor(size, config = {}) {
    this.config = config
    this.queue = []
    this.workers = new Map() // worker -> the job it's working on, or null

    // Only pass what the worker needs. The rest of the config can hold secrets
    // and values that can't be sent to a thread.
    const { ignorePatterns, replacementPatterns, baseUrl } = config
    try {
      for (let i = 0; i < size; i++) {
        this.addWorker({ ignorePatterns, replacementPatterns, baseUrl })
      }
    } catch {
      // extract() uses the workers that did start, or the current thread
    }
  }

  addWorker(workerData) {
    const worker = new Worker(
      new URL('./markdown-worker.js', import.meta.url),
      {
        workerData,
      }
    )
    this.workers.set(worker, null)

    worker.on('message', ({ result, error }) => {
      const job = this.workers.get(worker)
      if (!job) return // The pool was closed
      this.workers.set(worker, null)
      if (error) {
        job.reject(error)
      } else {
        job.resolve(result)
      }
      this.run()
    })
    worker.on('error', () => this.removeWorker(worker))
    worker.on('exit', () => this.removeWorker(worker))
  }

  removeWorker(worker) {
    const job = this.workers.get(worker)
    this.workers.delete(worker)
    if (job) this.queue.unshift(job)
    this.run()
  }

  /**
   * @param {string} text - The Markdown to parse.
   * @returns {Promise<Object>} The result of extractMarkdownHyperlinks.
   */
  extract(text) {
    const { promise, resolve, reject } = Promise.withResolvers()
    this.queue.push({ text, resolve, reject })
    this.run()
    return promise
  }

  run() {
    for (const [worker, job] of this.workers) {
      if (this.queue.length === 0) return
      if (job) continue
      const nextJob = this.queue.shift()
      this.workers.set(worker, nextJob)
      worker.postMessage(nextJob.text)
    }

    if (this.workers.size === 0) {
      for (const { text, resolve, reject } of this.queue.splice(0)) {
        try {
          resolve(extractMarkdownHyperlinks(text, this.config))
        } catch (error) {
          reject(error)
        }
      }
    }
  }

  // Stops the workers, and drops files that aren't parsed yet
  async close() {
    const workers = [...this.workers.keys()]
    this.queue = []
    this.workers.clear()
    await Promise.all(workers.map((worker) => worker.terminate()))
  }
}

export { MarkdownWorkerPool }
