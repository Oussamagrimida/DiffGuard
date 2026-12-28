import { expect, test } from 'bun:test'

import app, { API_CSP, DOCUMENT_CSP_REPORT_ONLY } from '../src/worker/index'
import { createAppEnv, createTestDb } from './helpers'

function envWithAssets() {
  const env = createAppEnv(createTestDb())
  env.ASSETS = {
    async fetch(request: Request) {
      const url = new URL(request.url)
      if (url.pathname.endsWith('.js')) {
        return new Response('console.log("ok")', {
          status: 200,
          headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
        })
      }
      if (url.pathname.endsWith('.css')) {
        return new Response('body{}', {
          status: 200,
          headers: { 'Content-Type': 'text/css; charset=utf-8' },
        })
      }
      return new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    },
  } as unknown as Fetcher
  return env
}

test('API JSON responses enforce strict API CSP and CORP without HTML report-only CSP', async () => {
  const env = envWithAssets()
  const res = await app.request('https://app.test/api/v1/health', undefined, env)
  expect(res.status).toBe(200)
  expect(res.headers.get('Content-Security-Policy')).toBe(API_CSP)
  expect(res.headers.get('Content-Security-Policy-Report-Only')).toBeNull()
  expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
  expect(res.headers.get('Cross-Origin-Opener-Policy')).toBeNull()
  expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(res.headers.get('X-Frame-Options')).toBe('DENY')
  expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
  expect(res.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()')
  expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000')
})

test('HTML document responses receive Stage A Content-Security-Policy-Report-Only, enforced frame-ancestors, and COOP', async () => {
  const env = envWithAssets()
  for (const path of ['/', '/login', '/dashboard', '/dashboard/reviews']) {
    const res = await app.request(`https://app.test${path}`, undefined, env)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'")
    const reportOnly = res.headers.get('Content-Security-Policy-Report-Only') ?? ''
    expect(reportOnly).toBe(DOCUMENT_CSP_REPORT_ONLY)
    expect(reportOnly).not.toContain('unsafe-eval')
    expect(reportOnly).not.toContain('upgrade-insecure-requests')
    expect(reportOnly).toContain("script-src 'self'")
    expect(reportOnly).toContain("style-src-elem 'self' https://fonts.googleapis.com")
    expect(reportOnly).toContain("style-src-attr 'unsafe-inline'")
    expect(reportOnly).toContain("img-src 'self' data: https://avatars.githubusercontent.com")
    expect(reportOnly).toContain("font-src 'self' https://fonts.gstatic.com")
    expect(reportOnly).toContain("connect-src 'self'")
    expect(reportOnly).toContain("object-src 'none'")
    expect(reportOnly).toContain("base-uri 'self'")
    expect(reportOnly).toContain("form-action 'self' https://github.com")
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin')
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
  }
})

test('Static JS/CSS assets receive CORP and nosniff without HTML CSP or COOP', async () => {
  const env = envWithAssets()
  const js = await app.request('https://app.test/assets/index-test.js', undefined, env)
  expect(js.status).toBe(200)
  expect(js.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'")
  expect(js.headers.get('Content-Security-Policy-Report-Only')).toBeNull()
  expect(js.headers.get('Cross-Origin-Opener-Policy')).toBeNull()
  expect(js.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
  expect(js.headers.get('X-Content-Type-Options')).toBe('nosniff')
})

test('HSTS is omitted on local HTTP requests and OAuth redirects preserve security headers', async () => {
  const env = envWithAssets()
  const localDoc = await app.request('http://127.0.0.1:5173/', undefined, env)
  expect(localDoc.headers.get('Strict-Transport-Security')).toBeNull()

  const oauthStart = await app.request('https://app.test/api/v1/auth/github/start', undefined, env)
  expect(oauthStart.status).toBe(302)
  expect(oauthStart.headers.get('Location')).toContain('https://github.com/login/oauth/authorize')
  expect(oauthStart.headers.get('Content-Security-Policy')).toBe(API_CSP)
  expect(oauthStart.headers.get('Set-Cookie')).toContain('dg_oauth_bind=')
  expect(oauthStart.headers.get('Set-Cookie')).toContain('HttpOnly')
  expect(oauthStart.headers.get('Set-Cookie')).toContain('SameSite=Lax')
})
