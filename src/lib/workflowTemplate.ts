// Central workflow template for the DiffGuard AI Code Reviewer Action.
// Every input name below was checked against the Action action.yml on the
// pinned commit. Update ACTION_REF to a new verified commit SHA when releasing
// a new Action version.

export const DIFFGUARD_URL = 'https://diffguard.oussamagrimida1970.workers.dev'
export const ACTION_REPOSITORY = 'Oussamagrimida/AI-Code-reviewer-Github-Action'
export const ACTION_REF = '1a2c982763bab1f1c891493db7d99e307e67c8e5'
export const ACTION_USES = `${ACTION_REPOSITORY}@${ACTION_REF}`
export const WORKFLOW_PATH = '.github/workflows/ai-reviewer.yml'
export const WORKFLOW_FILE_NAME = 'ai-reviewer.yml'

export const REQUIRED_SECRETS = [
  {
    name: 'NVIDIA_API_KEY',
    description: 'Your NVIDIA API key from build.nvidia.com. It enables the existing AI reviewer.',
  },
  {
    name: 'DIFFGUARD_ACTION_TOKEN',
    description: 'The one-time repository credential that authenticates reports sent to DiffGuard.',
  },
] as const

export const ACTION_INPUTS = {
  nvidiaApiKey: 'nvidia-api-key',
  githubToken: 'github-token',
  enableAutofix: 'enable-autofix',
  maxFixAttempts: 'max-fix-attempts',
  diffguardUrl: 'diffguard-url',
  diffguardToken: 'diffguard-token',
} as const

export type WorkflowTemplateOptions = {
  enableAutofix?: boolean
}

export function buildWorkflowYaml(options: WorkflowTemplateOptions = {}): string {
  const enableAutofix = options.enableAutofix === true
  const contentsPermission = enableAutofix ? 'write' : 'read'

  return `name: DiffGuard AI Code Review

on:
  pull_request:
    types: [opened, synchronize, reopened]
  workflow_dispatch:

permissions:
  contents: ${contentsPermission}
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest

    steps:
      - name: Run DiffGuard AI Reviewer
        uses: ${ACTION_USES}
        with:
          ${ACTION_INPUTS.nvidiaApiKey}: \${{ secrets.NVIDIA_API_KEY }}
          ${ACTION_INPUTS.githubToken}: \${{ secrets.GITHUB_TOKEN }}

          ${ACTION_INPUTS.enableAutofix}: ${enableAutofix}
          ${ACTION_INPUTS.maxFixAttempts}: '3'

          ${ACTION_INPUTS.diffguardUrl}: ${DIFFGUARD_URL}
          ${ACTION_INPUTS.diffguardToken}: \${{ secrets.DIFFGUARD_ACTION_TOKEN }}
`
}
