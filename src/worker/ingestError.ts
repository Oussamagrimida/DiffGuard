// Shared error type for Action result and Auto-Fix ingestion routes.

export class ActionIngestError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ActionIngestError'
    this.status = status
    this.code = code
  }
}
