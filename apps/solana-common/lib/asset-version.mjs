// apps/solana-common/lib/asset-version.mjs: stamp the page's own script and stylesheet URLs with a content hash.
//
// Why: a CDN in front of the page may rewrite a revalidating cache header into a long browser TTL, so a browser can keep
// an old stylesheet under new HTML. A URL that changes with the file's content (`/style.css?v=<hash>`) can never be
// served stale under a page that names the new hash. The servers match routes on the path, so the query is ignored there.

import crypto from 'node:crypto'

export const assetHash = (body) => crypto.createHash('sha256').update(body).digest('hex').slice(0, 12)

/**
 * `html` is the page as a string; `assets` maps a root path ('/style.css') to that file's bytes. Every src="..." or
 * href="..." naming one of those paths (with or without the leading slash, without a query already) gets `?v=<hash>`.
 */
export function versionAssetUrls (html, assets) {
  let out = String(html)
  for (const [route, body] of Object.entries(assets)) {
    const bare = route.replace(/^\//, '')
    const v = assetHash(body)
    for (const name of [route, bare]) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      out = out.replace(new RegExp(`((?:src|href)=")${escaped}(")`, 'g'), `$1${route}?v=${v}$2`)
    }
  }
  return out
}
