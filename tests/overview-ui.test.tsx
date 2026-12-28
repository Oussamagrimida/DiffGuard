import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  OverviewLoadError,
  formatOverviewLoadFailure,
  toOverviewLoadFailure,
} from '../src/dashboard/Overview'
import { ApiError, apiRequest } from '../src/lib/api'

test('overview load failure keeps the backend message and HTTP status', () => {
  const failure = toOverviewLoadFailure(new ApiError('Workspace not found.', 404))
  expect(failure).toEqual({ message: 'Workspace not found.', status: 404 })
  expect(formatOverviewLoadFailure(failure, 'ws-1')).toBe(
    'GET /api/v1/workspaces/ws-1/overview failed: Workspace not found. (HTTP 404)',
  )

  const html = renderToStaticMarkup(
    <OverviewLoadError workspaceId="ws-1" failure={failure} onRetry={() => {}} />,
  )
  expect(html).toContain('Could not load workspace overview.')
  expect(html).toContain('GET /api/v1/workspaces/ws-1/overview failed: Workspace not found. (HTTP 404)')
  expect(html).toContain('Try again')
  expect(html).toContain('role="alert"')
})

test('overview load failure renders an internal server error with the request status', () => {
  const failure = toOverviewLoadFailure(new ApiError('Internal server error.', 500))
  const html = renderToStaticMarkup(
    <OverviewLoadError workspaceId="w-dev-1" failure={failure} onRetry={() => {}} />,
  )
  expect(html).toContain('Could not load workspace overview.')
  expect(html).toContain('GET /api/v1/workspaces/w-dev-1/overview failed: Internal server error. (HTTP 500)')
  expect(html).toContain('Try again')
})

test('overview load failure handles network errors without an HTTP status', () => {
  const failure = toOverviewLoadFailure(new TypeError('Failed to fetch'))
  expect(failure).toEqual({ message: 'Failed to fetch', status: null })
  expect(formatOverviewLoadFailure(failure, 'ws-1')).toBe(
    'GET /api/v1/workspaces/ws-1/overview failed: Failed to fetch',
  )
})

test('apiRequest uses the HTTP status when an error response has no JSON message', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response('bad gateway', { status: 502 })) as typeof fetch
  try {
    await apiRequest('/workspaces/ws-1/overview')
    throw new Error('Expected apiRequest to throw')
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    const apiError = error as ApiError
    expect(apiError.status).toBe(502)
    expect(apiError.message).toBe('Request failed with HTTP 502.')
  } finally {
    globalThis.fetch = originalFetch
  }
})
