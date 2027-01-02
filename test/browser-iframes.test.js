import http from 'http'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createUrlChecker } from '../lib/batch-check-links.js'

let server
let baseUrl
let requests = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    if (req.url === '/frame') return // Never answers
    // Reject everything but the browser, so that it has to check the link
    if (!req.headers['upgrade-insecure-requests']) {
      res.writeHead(403)
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<h1>Page</h1><iframe src="/frame"></iframe>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

afterAll(() => {
  server.closeAllConnections()
  return new Promise((resolve) => server.close(resolve))
})

it('should not wait for iframes when the browser checks a page', async () => {
  const checker = createUrlChecker({ retryCount: 0, timeout: 5000 })
  try {
    // The second check makes sure that the page can be used again
    for (const path of ['/a', '/b']) {
      const result = await checker.check(baseUrl + path)
      expect(result).toMatchObject({ status: 'alive', status_code: 200 })
    }
  } finally {
    await checker.close()
  }
  expect(requests).toContain('GET /b')
  expect(requests).not.toContain('GET /frame')
})
