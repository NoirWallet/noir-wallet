import { appendFileSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  availablePreviews,
  githubRequest,
  previewKey,
  previewRuns,
  previewTargets
} from './lib/extension-preview.mjs'

export async function planPreview(pr, env, request) {
  const targets = previewTargets(pr)
  const fork = pr.head.repo.full_name !== pr.base.repo.full_name
  const runs = fork ? [] : await previewRuns(request, pr.head.sha)
  const prior = runs.filter(
    run =>
      run.repository?.full_name === env.GITHUB_REPOSITORY &&
      run.pull_requests?.some(item => item.number === pr.number)
  )
  const available = await availablePreviews(request, pr, prior, env)
  const include = targets
    .filter(service => !available.has(service))
    .map(service => ({
      service,
      key: previewKey(pr, service, env)
    }))
  return { include, verify: available.size === 0 }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env
  const { pull_request: pr } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
  const { include, verify } = await planPreview(
    { ...pr, merge_commit_sha: env.GITHUB_SHA },
    env,
    githubRequest(env.GITHUB_REPOSITORY, env.GH_TOKEN)
  )
  appendFileSync(
    env.GITHUB_OUTPUT,
    `matrix=${JSON.stringify({ include })}\nbuild=${include.length > 0}\nverify=${verify}\n`
  )
}
