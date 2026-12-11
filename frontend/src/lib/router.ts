import { useEffect, useMemo, useState } from 'react'

/**
 * Minimal client-side routing (no router dep): one button, one page.
 *
 * The app is one HTML file (vercel.json rewrites every path to
 * index.html), so a URL like /trade or /joke/9 loads the app and the
 * route is read from window.location.pathname. navigate() pushes a
 * history entry without a reload and fires a popstate event so the
 * route state updates; the back/forward buttons work via the native
 * popstate event.
 */

export type Route =
  | { name: 'home' }
  | { name: 'submit' }
  | { name: 'trade' }
  | { name: 'portfolio' }
  | { name: 'faq' }
  | { name: 'joke'; id: number }
  | { name: 'rescue-v1' }
  | { name: 'not-found' }

export function parseRoute(pathname: string): Route {
  if (pathname === '/' || pathname === '/index.html') return { name: 'home' }
  if (pathname === '/submit' || pathname === '/submit/') return { name: 'submit' }
  if (pathname === '/trade' || pathname === '/trade/') return { name: 'trade' }
  if (pathname === '/portfolio' || pathname === '/portfolio/') return { name: 'portfolio' }
  if (pathname === '/faq' || pathname === '/faq/') return { name: 'faq' }
  if (pathname === '/rescue-v1' || pathname === '/rescue-v1/') return { name: 'rescue-v1' }
  // Any /joke/<segment> is a detail route — a non-numeric segment
  // (e.g. /joke/abc) yields id NaN, which JokeDetail renders as
  // "Joke not found" instead of the generic 404 page.
  const m = pathname.match(/^\/joke\/([^/]+)\/?$/)
  if (m) return { name: 'joke', id: Number(m[1]) }
  return { name: 'not-found' }
}

export function useRoute(): Route {
  const [path, setPath] = useState(() => window.location.pathname)
  useEffect(() => {
    const onChange = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onChange)
    window.addEventListener('hashchange', onChange)
    return () => {
      window.removeEventListener('popstate', onChange)
      window.removeEventListener('hashchange', onChange)
    }
  }, [])
  // Memoized: parseRoute returns a fresh object every call, and a new
  // object identity re-ran the hash-scroll effect in App on EVERY
  // re-render — picking a token in the trade panel yanked the page
  // back to the top on a route change. The route only changes when
  // the path changes.
  return useMemo(() => parseRoute(path), [path])
}

export function navigate(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
