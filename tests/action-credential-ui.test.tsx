import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { IssuedCredentialDialog } from '../src/dashboard/Repositories'

const ISSUED_CREDENTIAL = `dgac_${'0123456789abcdef'.repeat(2)}.${'s'.repeat(43)}`

function renderDialog(options: { copied?: boolean; copyFailed?: boolean } = {}) {
  return renderToStaticMarkup(
    <IssuedCredentialDialog
      repository="acme-org/api"
      credential={ISSUED_CREDENTIAL}
      copied={options.copied ?? false}
      copyFailed={options.copyFailed ?? false}
      onCopy={() => {}}
      onClose={() => {}}
    />,
  )
}

test('issued credential dialog shows the value in a copyable field with copy, close and one-time notice', () => {
  const html = renderDialog()
  expect(html).toContain('role="dialog"')
  expect(html).toContain('aria-modal="true"')
  expect(html).toContain('Your new repository credential')
  expect(html).toContain('acme-org/api')
  expect(html).toContain('readOnly=""')
  expect(html).toContain(`value="${ISSUED_CREDENTIAL}"`)
  expect(html).toContain('Copy credential')
  expect(html).toContain('Close')
  expect(html).toContain('does not store or show the plaintext credential again')
  expect(html).toContain('rotate the credential')
  expect(html).toContain('Where to store it in GitHub')
  // The copy failure hint is hidden until a copy attempt fails.
  expect(html).not.toContain('Copy failed')
})

test('issued credential dialog reports a copy state and a copy failure hint', () => {
  const copied = renderDialog({ copied: true })
  expect(copied).toContain('Copied')

  const failed = renderDialog({ copyFailed: true })
  expect(failed).toContain('role="alert"')
  expect(failed).toContain('Copy failed')
  expect(failed).toContain('copy it manually')
})
