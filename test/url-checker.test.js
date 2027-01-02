import http from 'http'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { createUrlChecker } from '../lib/batch-check-links.js'

// A browser that sees the page as working, so tests can tell who decided
const browser = vi.hoisted(() => ({ visits: [] }))
vi.mock('puppeteer', () => ({
  default: {
    launch: async () => ({
      newPage: async () => ({
        setUserAgent: async () => {},
        setRequestInterception: async () => {},
        on: () => {},
        goto: async (url) => {
          browser.visits.push(url)
          return {
            status: () => 200,
            ok: () => true,
            request: () => ({ redirectChain: () => [] }),
          }
        },
      }),
      close: async () => {},
    }),
  },
}))

let server
let baseUrl
let requests = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    const isHead = req.method === 'HEAD'
    const statusCode =
      {
        '/no-head': isHead ? 405 : 200,
        '/missing': 404,
        '/gone': 410,
        '/blocked': 403,
        '/rate-limited': 429,
      }[req.url] ?? 200
    setTimeout(() => {
      res.writeHead(statusCode)
      res.end(isHead ? undefined : 'body')
    }, 20)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

afterAll(() => {
  server.closeAllConnections()
  return new Promise((resolve) => server.close(resolve))
})

beforeEach(() => {
  requests = []
  browser.visits = []
})

async function check(path, options) {
  const checker = createUrlChecker({ retryCount: 0, ...options })
  try {
    return await checker.check(baseUrl + path)
  } finally {
    await checker.close()
  }
}

describe('createUrlChecker', () => {
  it('should request a URL once when it is checked several times at once', async () => {
    const checker = createUrlChecker()
    const results = await Promise.all(
      Array.from({ length: 5 }, () => checker.check(`${baseUrl}/ok`))
    )
    await checker.close()

    expect(results.every(({ status }) => status === 'alive')).toBe(true)
    expect(requests).toEqual(['HEAD /ok'])
  })

  it('should retry with GET, not the browser, when a server rejects HEAD', async () => {
    const result = await check('/no-head')
    expect(result).toMatchObject({ status: 'alive', status_code: 200 })
    expect(requests).toEqual(['HEAD /no-head', 'GET /no-head'])
    expect(browser.visits).toEqual([])
  })

  it('should not send another request when it is rate limited', async () => {
    await check('/rate-limited')
    expect(requests).toEqual(['HEAD /rate-limited'])
    expect(browser.visits).toHaveLength(1)
  })

  it('should confirm 404 in the browser by default', async () => {
    const result = await check('/missing')
    expect(result.status).toBe('alive')
    expect(browser.visits).toEqual([`${baseUrl}/missing`])
  })

  it.each([
    ['/missing', 404],
    ['/gone', 410],
  ])(
    'should report %s without the browser when confirmNotFoundInBrowser is false',
    async (path, statusCode) => {
      const result = await check(path, { confirmNotFoundInBrowser: false })
      expect(result).toMatchObject({ status: 'error', status_code: statusCode })
      expect(browser.visits).toEqual([])
    }
  )

  it('should still use the browser for 403 when confirmNotFoundInBrowser is false', async () => {
    const result = await check('/blocked', { confirmNotFoundInBrowser: false })
    expect(result.status).toBe('alive')
    expect(browser.visits).toEqual([`${baseUrl}/blocked`])
  })

  describe('when fetch() fails', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    function networkError(code) {
      return new TypeError('fetch failed', {
        cause: Object.assign(new Error(code), { code }),
      })
    }

    function refusedOnAllAddresses() {
      const { cause } = networkError('ECONNREFUSED')
      return new TypeError('fetch failed', {
        cause: new AggregateError([cause, cause]),
      })
    }

    it.each([
      ['a domain that does not exist', networkError('ENOTFOUND'), 1],
      ['a refused connection', networkError('ECONNREFUSED'), 1],
      ['a connection refused on all addresses', refusedOnAllAddresses(), 1],
      ['a connection timeout', networkError('UND_ERR_CONNECT_TIMEOUT'), 2],
      ['a connection reset', networkError('ECONNRESET'), 4],
    ])(
      'should limit the attempts for %s, then use the browser',
      async (_, error, attempts) => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(error)
        const result = check('/ok', { retryCount: 3 })
        await vi.runAllTimersAsync()

        expect((await result).status).toBe('alive')
        expect(fetchMock).toHaveBeenCalledTimes(attempts)
        expect(browser.visits).toHaveLength(1)
      }
    )

    it('should retry once when a server never answers', async () => {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
        (_, { signal }) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason))
          })
      )
      const result = check('/ok', { retryCount: 3 })
      await vi.runAllTimersAsync()

      await result
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(browser.visits).toHaveLength(1)
    })

    it('should not leave a timer running after a failure', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(
        networkError('ECONNREFUSED')
      )
      await check('/ok')
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
