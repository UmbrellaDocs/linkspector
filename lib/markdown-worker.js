import { parentPort, workerData } from 'worker_threads'
import { extractMarkdownHyperlinks } from './extract-markdown-hyperlinks.js'

// Parses Markdown in a worker thread. See MarkdownWorkerPool.
parentPort.on('message', (text) => {
  try {
    const result = extractMarkdownHyperlinks(text, workerData)
    parentPort.postMessage({ result })
  } catch (error) {
    parentPort.postMessage({ error })
  }
})
