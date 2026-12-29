import http from 'http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createUrlChecker } from '../../lib/batch-check-links.js'
import { getConfiguredHeaders } from '../../lib/http-headers.js'

describe('getConfiguredHeaders', () => {
  const headers = { Authorization: 'Bearer secret' }
  const httpHeaders = [
    { url: ['https://example.com/docs', 'https://api.example.com'], headers },
    { url: ['https://example.com'], headers: { Foo: 'Bar' } },
  ]

  it.each([
    'https://example.com/docs',
    'https://example.com/docs/setup?a=b#c',
    'https://api.example.com/any/path',
    'https://API.example.com:443/',
  ])('should return the headers for %s', (url) => {
    expect(getConfiguredHeaders(url, httpHeaders)).toEqual(headers)
  })

  it('should use the first entry that covers the URL', () => {
    expect(
      getConfiguredHeaders('https://example.com/docs2', httpHeaders)
    ).toEqual({ Foo: 'Bar' })
  })

  it.each([
    'http://api.example.com/',
    'https://api.example.com:8443/',
    'https://api.example.com.evil.test/',
    'https://api.example.com@evil.test/',
    'https://evil.test/?u=https://api.example.com',
    'https://evil.test/https://api.example.com',
    'not a url',
  ])('should return no headers for %s', (url) => {
    expect(getConfiguredHeaders(url, httpHeaders)).toEqual({})
  })
})

// These use real requests and a real browser, to see what servers receive
describe('httpHeaders', () => {
  const servers = []
  let site
  let otherSite
  let requests

  const sameSiteRedirects = {
    fetch: '/fetch/private',
    browser: '/browser/private',
  }

  // The browser asks for HTML, and fetch() doesn't
  const isBrowser = (req) => req.headers.accept?.includes('text/html')

  async function startServer(name) {
    const server = http.createServer((req, res) => {
      const from = isBrowser(req) ? 'browser' : 'fetch'
      requests.push({
        request: `${from} ${name}${req.url}`,
        token: req.headers['x-token'],
        userAgent: req.headers['user-agent'],
      })
      const [, kind, target] = req.url.split('/')
      if (kind.startsWith('browser') && from === 'fetch') {
        res.writeHead(403)
      } else if (target === 'redirect') {
        res.writeHead(302, { Location: `${otherSite}/end` })
      } else if (target === 'same-site') {
        res.writeHead(302, { Location: sameSiteRedirects[kind] })
      } else if (target === 'private' && req.headers['x-token'] !== 'secret') {
        res.writeHead(401)
      }
      res.end()
    })
    servers.push(server)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${server.address().port}`
  }

  beforeAll(async () => {
    site = await startServer('site')
    otherSite = await startServer('other')
  })

  afterAll(() =>
    Promise.all(
      servers.map((server) => {
        server.closeAllConnections()
        return new Promise((resolve) => server.close(resolve))
      })
    )
  )

  beforeEach(() => {
    requests = []
  })

  async function check(path, headers = { 'X-Token': 'secret' }) {
    const checker = createUrlChecker({
      retryCount: 0,
      httpHeaders: [{ url: [site], headers }],
    })
    try {
      return await checker.check(site + path)
    } finally {
      await checker.close()
    }
  }

  const sentBy = (client) =>
    requests.filter(({ request }) => request.startsWith(client))

  it.each(['fetch', 'browser'])('should be sent by %s', async (client) => {
    const result = await check(`/${client}/private`)
    expect(result).toMatchObject({ status: 'alive', status_code: 200 })
    expect(sentBy(client).every(({ token }) => token === 'secret')).toBe(true)
  })

  it.each(['fetch', 'browser'])(
    'should be sent by %s after a redirect on the same site',
    async (client) => {
      const result = await check(`/${client}/same-site`)
      expect(result).toMatchObject({ status: 'alive', status_code: 200 })
      expect(result.error_message).toBe(
        `redirected to ${site}/${client}/private`
      )
    }
  )

  it.each(['fetch', 'browser'])(
    'should not be sent by %s after a redirect to another site',
    async (client) => {
      const result = await check(`/${client}/redirect`)
      expect(result).toMatchObject({ status: 'alive', status_code: 200 })
      expect(result.error_message).toBe(`redirected to ${otherSite}/end`)
      expect(
        sentBy(client).map(({ request, token }) => [request, token])
      ).toEqual([
        [`${client} site/${client}/redirect`, 'secret'],
        [`${client} other/end`, undefined],
      ])
    }
  )

  it.each(['fetch', 'browser'])(
    'should replace the default headers of %s',
    async (client) => {
      await check(`/${client}/page`, { 'User-Agent': 'custom' })
      expect(sentBy(client).map(({ userAgent }) => userAgent)).toEqual([
        'custom',
      ])
    }
  )
})
