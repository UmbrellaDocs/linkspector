import puppeteer from 'puppeteer'
import url from 'url'
import { checkFileExistence } from './check-file-links.js'
import { getConfiguredHeaders } from './http-headers.js'
import { MarkdownFiles } from './markdown-files.js'

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.5112.79 Safari/537.36'
const DEFAULT_TIMEOUT = 30000
const MAX_REDIRECTS = 20 // The same as fetch()

function isUrl(s) {
  try {
    new url.URL(s)
    return true
  } catch (err) {
    return false
  }
}

function getHostname(urlString) {
  try {
    return new url.URL(urlString).hostname
  } catch {
    return null
  }
}

function createLinkStatus(link, status, statusCode, errorMessage = null) {
  return {
    link: link.url,
    status,
    status_code: statusCode,
    line_number: link.position ? link.position.start.line : null,
    position: link.position,
    error_message: errorMessage,
  }
}

// Sleep helper for backoff and rate limit waits
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Parse Retry-After header value to milliseconds
function parseRetryAfter(headerValue) {
  if (!headerValue) return null
  const seconds = Number(headerValue)
  if (!isNaN(seconds)) {
    return Math.min(seconds * 1000, 60000) // Cap at 60s
  }
  // Try parsing as HTTP date
  const date = new Date(headerValue)
  if (!isNaN(date.getTime())) {
    const ms = date.getTime() - Date.now()
    return Math.min(Math.max(ms, 0), 60000) // Cap at 60s
  }
  return null
}

async function processLink(
  link,
  page,
  aliveStatusCodes,
  followRedirects,
  timeout
) {
  let status = null
  let statusCode = null
  let errorMessage = null

  try {
    if (isUrl(link.url)) {
      let response = await page.goto(link.url, {
        waitUntil: 'load',
        timeout,
      })

      // page.goto() returns null for same-document navigations, e.g. when a
      // reused page already has this URL loaded and only the hash differs.
      // Reset the page and navigate again to get a real response.
      if (!response) {
        await page.goto('about:blank')
        response = await page.goto(link.url, {
          waitUntil: 'load',
          timeout,
        })
      }

      if (!response) {
        throw new Error('Navigation did not return a response.')
      }

      statusCode = response.status()
      const redirectChain = response.request().redirectChain()

      if (!followRedirects && redirectChain.length > 0) {
        status = 'error'
        const originalStatusCode = redirectChain[0].response().status()
        errorMessage = `Link redirected (from ${redirectChain[0].url()} status: ${originalStatusCode} to ${response.url()}), but followRedirects is set to false.`
        statusCode = originalStatusCode !== 0 ? originalStatusCode : statusCode
      } else if (aliveStatusCodes && aliveStatusCodes.includes(statusCode)) {
        status = 'assumed alive'
      } else if (statusCode === 304) {
        status = 'alive'
        if (redirectChain.length > 0) {
          errorMessage = `redirected to ${response.url()}`
        }
      } else {
        status = response.ok() ? 'alive' : 'error'
        if (status === 'alive' && redirectChain.length > 0) {
          errorMessage = `redirected to ${response.url()}`
        }
      }
    }
  } catch (error) {
    status = 'error'
    errorMessage = error.message
  }

  return createLinkStatus(link, status, statusCode, errorMessage)
}

// Simple semaphore for concurrency limiting
class Semaphore {
  constructor(max) {
    this.max = max
    this.count = 0
    this.queue = []
  }

  async acquire() {
    if (this.count < this.max) {
      this.count++
      return
    }
    return new Promise((resolve) => this.queue.push(resolve))
  }

  release() {
    if (this.queue.length > 0) {
      this.queue.shift()()
    } else {
      this.count--
    }
  }
}

// Page pool for reusing Puppeteer pages
class PagePool {
  constructor(browser, poolSize, userAgent, httpHeaders) {
    this.browser = browser
    this.poolSize = poolSize
    this.userAgent = userAgent
    this.httpHeaders = httpHeaders
    this.available = []
    this.creating = 0
    this.totalCreated = 0
    this.waitQueue = []
  }

  async _createPage() {
    const page = await this.browser.newPage()
    await page.setUserAgent(this.userAgent)
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      if (request.isInterceptResolutionHandled()) return
      // Only the page itself matters, but page.goto() would wait for its iframes
      if (request.frame()?.parentFrame()) {
        request.abort()
        return
      }
      const resourceType = request.resourceType()
      if (
        resourceType === 'font' ||
        resourceType === 'image' ||
        resourceType === 'media' ||
        resourceType === 'script' ||
        resourceType === 'stylesheet' ||
        resourceType === 'other' ||
        resourceType === 'websocket'
      ) {
        request.abort()
      } else if (request.isNavigationRequest()) {
        // Redirects come through here too, each with its own URL
        const headers = getConfiguredHeaders(request.url(), this.httpHeaders)
        request.continue({
          headers: {
            ...request.headers(),
            ...Object.fromEntries(
              // Puppeteer's names are in lowercase
              Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
            ),
          },
        })
      } else {
        request.continue()
      }
    })
    return page
  }

  async acquire() {
    if (this.available.length > 0) {
      return this.available.pop()
    }
    if (this.totalCreated < this.poolSize) {
      this.totalCreated++
      return this._createPage()
    }
    return new Promise((resolve) => this.waitQueue.push(resolve))
  }

  release(page) {
    if (this.waitQueue.length > 0) {
      this.waitQueue.shift()(page)
    } else {
      this.available.push(page)
    }
  }
}

// Custom fetch that ignores SSL errors when configured
async function fetchIgnoringSsl(url, options) {
  // Node's native fetch doesn't support rejectUnauthorized,
  // so we use the https agent approach via undici dispatcher or
  // fall back to a custom approach for HTTPS URLs
  if (options._ignoreSslErrors && url.startsWith('https:')) {
    const { Agent } = await import('undici')
    const dispatcher = new Agent({
      connect: { rejectUnauthorized: false },
    })
    const { signal, _ignoreSslErrors, ...rest } = options
    return fetch(url, { ...rest, signal, dispatcher })
  }
  const { _ignoreSslErrors, ...rest } = options
  return fetch(url, rest)
}

// Fetch a URL with the headers for that URL. fetch() would send the same custom
// headers to every site in a chain of redirects, so follow redirects here.
async function fetchWithHeaders(linkUrl, options, getHeaders) {
  let currentUrl = linkUrl

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await fetchIgnoringSsl(currentUrl, {
      ...options,
      redirect: 'manual',
      headers: getHeaders(currentUrl),
    })
    const location = response.headers.get('location')
    const isRedirect =
      [301, 302, 303, 307, 308].includes(response.status) && location

    if (!isRedirect || options.redirect === 'manual') {
      // Report the redirects as fetch() does
      Object.defineProperty(response, 'redirected', { value: redirects > 0 })
      return response
    }

    response.body?.cancel().catch(() => {})
    currentUrl = new URL(location, currentUrl).href
  }

  throw new Error(`Too many redirects from ${linkUrl}`)
}

// Errors that trying again a few seconds later is unlikely to fix
const PERMANENT_ERROR_CODES = ['ENOTFOUND', 'ECONNREFUSED']
const TIMEOUT_ERROR_CODES = [
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
]
// Each timeout is a long wait, and the browser tries the link again anyway
const MAX_TIMEOUT_RETRIES = 1

// How many times to retry after this error, given the configured number
function getRetryLimit(error, retryCount) {
  if (error.name === 'AbortError') {
    return Math.min(retryCount, MAX_TIMEOUT_RETRIES)
  }
  // fetch() puts the network error in `cause`. When a host has several
  // addresses, that holds one error for each of them.
  const causes = error.cause?.errors ?? [error.cause]
  const codes = causes.map((cause) => cause?.code)
  if (codes.every((code) => PERMANENT_ERROR_CODES.includes(code))) {
    return 0
  }
  if (codes.some((code) => TIMEOUT_ERROR_CODES.includes(code))) {
    return Math.min(retryCount, MAX_TIMEOUT_RETRIES)
  }
  return retryCount
}

// Fetch a URL with retry, exponential backoff, and rate limit handling
async function fetchWithRetry(
  linkUrl,
  fetchOptions,
  {
    retryCount = 3,
    timeout = DEFAULT_TIMEOUT,
    getHeaders,
    ignoreSslErrors = false,
  }
) {
  let lastError = null
  let lastResponse = null

  for (let attempt = 0; attempt <= retryCount; attempt++) {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await fetchWithHeaders(
        linkUrl,
        {
          ...fetchOptions,
          signal: controller.signal,
          _ignoreSslErrors: ignoreSslErrors,
        },
        getHeaders
      )
      clearTimeout(timeoutId)

      // Handle rate limiting
      if (response.status === 429) {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'))
        const waitMs =
          retryAfter || Math.min(1000 * Math.pow(2, attempt), 30000)
        if (attempt < retryCount) {
          await sleep(waitMs)
          continue
        }
        lastResponse = response
        break
      }

      return response
    } catch (error) {
      lastError = error
      if (attempt >= getRetryLimit(error, retryCount)) break
      // Exponential backoff: 1s, 2s, 4s...
      await sleep(Math.min(1000 * Math.pow(2, attempt), 10000))
    } finally {
      clearTimeout(timeoutId)
    }
  }

  // Return last response if we got one (e.g., 429 after all retries)
  if (lastResponse) return lastResponse
  // Otherwise throw the last error
  throw lastError
}

// Concurrency limits, shared by every file in a run
const MAX_REQUESTS = 100
const MAX_REQUESTS_PER_HOST = 10
const MAX_BROWSER_PAGES = 10

// Statuses that mean the page doesn't exist
const NOT_FOUND_STATUS_CODES = [404, 410]

/**
 * Creates a checker for http(s) links. Share one checker between all files in
 * a run: each URL is requested once, even when several files ask for it at the
 * same time, and the concurrency limits apply to the run as a whole.
 *
 * Call close() when done to shut down the browser, if one was started.
 */
function createUrlChecker(options = {}) {
  const {
    retryCount = 3,
    aliveStatusCodes,
    httpHeaders = [],
    followRedirects = true,
    timeout = DEFAULT_TIMEOUT,
    userAgent = DEFAULT_USER_AGENT,
    ignoreSslErrors = false,
    confirmNotFoundInBrowser = true,
  } = options

  const checks = new Map() // url -> promise of its result
  const requestSemaphore = new Semaphore(MAX_REQUESTS)
  const hostSemaphores = new Map()

  // Domains that fail fetch but succeed in the browser go straight to it
  const browserSuccesses = new Map()
  const browserOnlyHosts = new Set()

  // The browser is only started when a link needs it
  let browserPromise = null
  let pagePoolPromise = null

  function getHostSemaphore(hostname) {
    if (!hostSemaphores.has(hostname)) {
      hostSemaphores.set(hostname, new Semaphore(MAX_REQUESTS_PER_HOST))
    }
    return hostSemaphores.get(hostname)
  }

  function getPagePool() {
    if (!pagePoolPromise) {
      const args = ['--disable-features=DialMediaRouteProvider']
      if (ignoreSslErrors) {
        args.push('--ignore-certificate-errors')
      }
      // Running Chrome as root requires --no-sandbox (common in containers)
      if (process.getuid && process.getuid() === 0) {
        args.push('--no-sandbox')
      }
      browserPromise = Promise.resolve(
        puppeteer.launch({ headless: 'new', args })
      )
      pagePoolPromise = browserPromise.then(
        (browser) =>
          new PagePool(browser, MAX_BROWSER_PAGES, userAgent, httpHeaders)
      )
    }
    return pagePoolPromise
  }

  // Headers for one request. Configured headers replace the default ones.
  function getHeaders(requestUrl) {
    const headers = new Headers({ 'User-Agent': userAgent })

    // Authenticate GitHub requests to avoid 429 rate limiting
    const githubToken = process.env.GITHUB_TOKEN
    if (
      githubToken &&
      ['https://github.com', 'https://www.github.com'].includes(
        new URL(requestUrl).origin
      )
    ) {
      headers.set('Authorization', `Bearer ${githubToken}`)
    }

    const configured = getConfiguredHeaders(requestUrl, httpHeaders)
    for (const [name, value] of Object.entries(configured)) {
      headers.set(name, value)
    }
    return headers
  }

  // Turn a response into a result, or null if it doesn't show a working link
  function getResult(response) {
    const statusCode = response.status

    if (
      !followRedirects &&
      (response.type === 'opaqueredirect' ||
        [301, 302, 307, 308].includes(statusCode))
    ) {
      const redirectedTo = response.headers.get('location')
      return {
        status: 'error',
        status_code: statusCode === 0 ? 302 : statusCode,
        error_message: `Link redirected${redirectedTo ? ' to ' + redirectedTo : ''}, but followRedirects is set to false.`,
      }
    }

    if (response.ok || statusCode === 304) {
      return {
        status: 'alive',
        status_code: statusCode,
        error_message: response.redirected
          ? `redirected to ${response.url}`
          : null,
      }
    }

    if (aliveStatusCodes && aliveStatusCodes.includes(statusCode)) {
      return {
        status: 'assumed alive',
        status_code: statusCode,
        error_message: null,
      }
    }

    return null
  }

  // Check a URL without the browser. Returns null if the browser should decide.
  async function checkWithFetch(linkUrl) {
    const fetchOptions = {
      redirect: followRedirects ? 'follow' : 'manual',
    }

    const requestSettings = { timeout, getHeaders, ignoreSslErrors }

    try {
      const headResponse = await fetchWithRetry(
        linkUrl,
        { ...fetchOptions, method: 'HEAD' },
        { ...requestSettings, retryCount }
      )
      const headResult = getResult(headResponse)
      if (headResult) return headResult

      // Still rate limited after all retries, so don't add another request
      if (headResponse.status === 429) return null

      // Some servers reject HEAD, or answer it with the wrong status
      const response = await fetchWithRetry(
        linkUrl,
        { ...fetchOptions, method: 'GET' },
        { ...requestSettings, retryCount: 0 }
      )
      // Only the status matters, so don't download the page
      response.body?.cancel().catch(() => {})

      const result = getResult(response)
      if (result) return result

      if (
        !confirmNotFoundInBrowser &&
        NOT_FOUND_STATUS_CODES.includes(response.status)
      ) {
        return {
          status: 'error',
          status_code: response.status,
          error_message: null,
        }
      }
    } catch {
      // The browser decides, and reports the error if it fails too
    }
    return null
  }

  async function checkWithBrowser(linkUrl, hostname) {
    const pagePool = await getPagePool()
    const page = await pagePool.acquire()
    try {
      const { status, status_code, error_message } = await processLink(
        { url: linkUrl },
        page,
        aliveStatusCodes,
        followRedirects,
        timeout
      )
      if (status === 'alive') {
        const successes = (browserSuccesses.get(hostname) || 0) + 1
        browserSuccesses.set(hostname, successes)
        if (successes >= 2) {
          browserOnlyHosts.add(hostname)
        }
      }
      return { status, status_code, error_message }
    } finally {
      pagePool.release(page)
    }
  }

  async function checkUrl(linkUrl) {
    const hostname = getHostname(linkUrl)

    if (!browserOnlyHosts.has(hostname)) {
      // Wait for the host first, so that links queued for a busy host don't
      // use up the slots that links to other hosts could have
      const hostSemaphore = getHostSemaphore(hostname)
      await hostSemaphore.acquire()
      await requestSemaphore.acquire()
      try {
        const result = await checkWithFetch(linkUrl)
        if (result) return result
      } finally {
        requestSemaphore.release()
        hostSemaphore.release()
      }
    }

    return checkWithBrowser(linkUrl, hostname)
  }

  return {
    check(linkUrl) {
      if (!checks.has(linkUrl)) {
        checks.set(linkUrl, checkUrl(linkUrl))
      }
      return checks.get(linkUrl)
    },

    async close() {
      if (!browserPromise) return
      // If the browser didn't start, the checks that needed it have failed
      const browser = await browserPromise.catch(() => null)
      await browser?.close()
    },
  }
}

/**
 * Checks the links found in one file. Pass `urlChecker` and `markdownFiles` in
 * the options to share them between files.
 */
async function checkHyperlinks(nodes, options = {}, filePath) {
  const urlChecker = options.urlChecker ?? createUrlChecker(options)
  const markdownFiles = options.markdownFiles ?? new MarkdownFiles(options)

  const links = nodes.filter(
    (node) =>
      node.type === 'link' ||
      node.type === 'definition' ||
      node.type === 'image'
  )

  let linkStatusList
  try {
    linkStatusList = await Promise.all(
      links.map(async (link) => {
        if (isUrl(link.url)) {
          const result = await urlChecker.check(link.url)
          return createLinkStatus(
            link,
            result.status,
            result.status_code,
            result.error_message
          )
        }
        const fileStatus = await checkFileExistence(
          link,
          filePath,
          markdownFiles
        )
        return createLinkStatus(
          link,
          fileStatus.status,
          fileStatus.statusCode,
          fileStatus.errorMessage
        )
      })
    )
  } finally {
    if (!options.urlChecker) {
      await urlChecker.close()
    }
  }

  if (options.checkGithubArchived) {
    await checkArchivedGithubRepos(linkStatusList)
  }

  return linkStatusList
}

// Extract owner/repo from a GitHub URL. Returns null if not a repo URL.
function extractGithubRepo(urlString) {
  try {
    const parsed = new url.URL(urlString)
    if (
      parsed.hostname !== 'github.com' &&
      parsed.hostname !== 'www.github.com'
    ) {
      return null
    }
    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts.length < 2) return null
    return `${parts[0]}/${parts[1]}`
  } catch {
    return null
  }
}

// Check alive GitHub links for archived repos via the GitHub API
async function checkArchivedGithubRepos(linkStatusList) {
  const token = process.env.GITHUB_TOKEN

  // Collect unique repos from alive GitHub links
  const repoToIndices = new Map()
  for (let i = 0; i < linkStatusList.length; i++) {
    const entry = linkStatusList[i]
    if (entry.status !== 'alive' && entry.status !== 'assumed alive') continue
    const repo = extractGithubRepo(entry.link)
    if (!repo) continue
    if (!repoToIndices.has(repo)) repoToIndices.set(repo, [])
    repoToIndices.get(repo).push(i)
  }

  if (repoToIndices.size === 0) return

  const semaphore = new Semaphore(5)
  const promises = []

  for (const [repo, indices] of repoToIndices) {
    promises.push(
      (async () => {
        await semaphore.acquire()
        try {
          const headers = {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'linkspector',
          }
          if (token) {
            headers['Authorization'] = `Bearer ${token}`
          }
          const controller = new AbortController()
          const timeoutId = setTimeout(() => controller.abort(), 10000)

          const response = await fetch(`https://api.github.com/repos/${repo}`, {
            headers,
            signal: controller.signal,
          })
          clearTimeout(timeoutId)

          if (response.ok) {
            const data = await response.json()
            if (data.archived === true) {
              for (const idx of indices) {
                linkStatusList[idx].status = 'warning'
                linkStatusList[idx].error_message = 'Repository is archived'
              }
            }
          }
        } catch {
          // Silently ignore API errors — archive check is best-effort
        } finally {
          semaphore.release()
        }
      })()
    )
  }

  await Promise.all(promises)
}

export { checkHyperlinks, createUrlChecker }
