function parseUrl(value) {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

// A configured URL covers its own path and the paths below it, on the same
// scheme, host, and port. Headers can hold secrets, so it isn't enough for the
// configured URL to appear somewhere in the link, such as in its query.
function isCovered(url, configuredUrl) {
  if (!configuredUrl || url.origin !== configuredUrl.origin) return false
  const path = configuredUrl.pathname
  const folder = path.endsWith('/') ? path : `${path}/`
  return url.pathname === path || url.pathname.startsWith(folder)
}

/**
 * Returns the headers configured for a URL. Call it again for every redirect,
 * so that headers aren't sent to a site they weren't configured for.
 *
 * @param {string} requestUrl - The URL that is about to be requested.
 * @param {Array} httpHeaders - The `httpHeaders` setting.
 * @returns {Object} The headers of the first entry that covers the URL.
 */
function getConfiguredHeaders(requestUrl, httpHeaders = []) {
  const url = parseUrl(requestUrl)
  if (!url) return {}
  const entry = httpHeaders.find((item) =>
    item.url.some((configuredUrl) => isCovered(url, parseUrl(configuredUrl)))
  )
  return entry?.headers ?? {}
}

export { getConfiguredHeaders }
