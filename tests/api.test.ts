import { expect, test } from 'bun:test'
import app from '../src/worker/index'

const routes = ['/api/v1/subscribe']

test('malformed public form input is rejected with JSON rather than a server error', async () => {
  for (const route of routes) {
    for (const body of ['null', '[]', '{}', '{', '{"email": {}}']) {
      const response = await app.request(`https://example.test${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
      expect(response.status).toBeGreaterThanOrEqual(400)
      expect(response.status).toBeLessThan(500)
      expect((await response.json()).error).toBeString()
    }
  }
})

test('oversized requests and unknown API routes never fall through to HTML', async () => {
  const oversized = await app.request(`https://example.test${routes[0]}`, {
    method: 'POST',
    body: 'x'.repeat(20_000),
  })
  expect(oversized.status).toBe(413)
  const missing = await app.request('https://example.test/api/missing')
  expect(missing.status).toBe(404)
  expect((await missing.json()).error).toBeString()
  const missingV1 = await app.request('https://example.test/api/v1/missing')
  expect(missingV1.status).toBe(404)
  expect((await missingV1.json()).error).toBeString()
})

test('health endpoint and API base prefix respond under /api/v1', async () => {
  const health = await app.request('https://example.test/api/v1/health')
  expect(health.status).toBe(200)
  expect(await health.json()).toEqual({ ok: true })

  const oldPath = await app.request('https://example.test/api/health')
  expect(oldPath.status).toBe(404)
})

test('removed demo password auth routes return JSON 404', async () => {
  for (const route of ['/api/v1/auth/register', '/api/v1/auth/login']) {
    const response = await app.request(`https://example.test${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dev@example.test', password: 'longenough' }),
    })
    expect(response.status).toBe(404)
    expect((await response.json()).error).toBeString()
  }
})
