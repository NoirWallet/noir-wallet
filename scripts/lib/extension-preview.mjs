import { createHash } from 'node:crypto'

export const workflowPath = '.github/workflows/extension-ci.yml'
export const services = ['production', 'staging']
export const positiveId = value => Number.isSafeInteger(value) && value > 0
export const shaPattern = /^[0-9a-f]{40}$/

export function previewTargets(pr) {
  if (pr.head.repo.full_name !== pr.base.repo.full_name) return ['production']
  const labels = pr.labels.map(label => label.name)
  if (labels.includes('build:both')) return services
  return labels.includes('build:staging') ? ['staging'] : ['production']
}

export function previewKey(pr, service, env) {
  const fork = pr.head.repo.full_name !== pr.base.repo.full_name
  const prefix = service === 'staging' ? 'STAGING_' : ''
  const inputs = [
    pr.number,
    pr.head.sha,
    pr.base.sha,
    pr.merge_commit_sha,
    service,
    ...(fork
      ? ['fork']
      : [
          env.PR_APP_ORIGIN,
          env.PR_WORKBENCH_ORIGIN,
          env.EVM_HISTORY_API_ORIGIN,
          env[`${prefix}RHEA_SEND_ACCESS_TOKEN`],
          env[`${prefix}RHEA_SWAP_ACCESS_TOKEN`]
        ])
  ]
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 24)
}

export function previewIdentity(artifact, number) {
  const match = /^noir-wallet-(production|staging)-pr\.(\d+)\.([a-f0-9]{24})$/.exec(artifact.name)
  const legacy = /^noir-wallet-development-v(\d+)\.\d+\.\d+-pr\.(\d+)\.([a-f0-9]{7})$/.exec(
    artifact.name
  )
  if (
    (!match && !(legacy && Number(legacy[1]) >= 2)) ||
    (match ?? legacy)[2] !== String(number) ||
    !positiveId(artifact.id) ||
    artifact.expired ||
    !(artifact.size_in_bytes > 0) ||
    !Number.isFinite(Date.parse(artifact.created_at)) ||
    !Number.isFinite(Date.parse(artifact.expires_at))
  )
    return null
  return match ? { service: match[1], key: match[3] } : { service: 'legacy', key: legacy[3] }
}

export async function pages(request, route, key) {
  const items = []
  for (let page = 1; page <= 20; page++) {
    const result = await request(
      `${route}${route.includes('?') ? '&' : '?'}per_page=100&page=${page}`
    )
    const batch = key ? result?.[key] : result
    if (!Array.isArray(batch)) throw new Error('Invalid GitHub list response')
    items.push(...batch)
    if (batch.length < 100) return items
  }
  throw new Error('GitHub list exceeds the supported limit')
}

export function matchesRunHead(pr, run) {
  return pr.head?.sha === run.head_sha && pr.head.repo?.id === run.head_repository?.id
}

export async function previewRuns(request, sha) {
  const runs = await pages(
    request,
    `actions/workflows/extension-ci.yml/runs?event=pull_request&head_sha=${sha}`,
    'workflow_runs'
  )
  return runs.filter(
    run =>
      run.path === workflowPath &&
      run.event === 'pull_request' &&
      run.display_title !== 'Skip extension preview'
  )
}

export async function successfulBuild(request, run, service) {
  if (run.status !== 'completed') return false
  if (run.conclusion === 'success') return true
  if (run.conclusion !== 'failure' || service === 'legacy') return false
  const jobs = await pages(request, `actions/runs/${run.id}/jobs`, 'jobs')
  return jobs.some(job => job.name === `Build ${service}` && job.conclusion === 'success')
}

export async function availablePreviews(request, pr, runs, env, legacy = false) {
  const found = new Map()
  if (![pr.base.sha, pr.head.sha, pr.merge_commit_sha].every(sha => shaPattern.test(sha)))
    return found
  const allowed = legacy
    ? ['legacy']
    : pr.head.repo.full_name === pr.base.repo.full_name
      ? services
      : ['production']
  for (const run of [...runs].sort((left, right) => right.id - left.id)) {
    if (
      run.status !== 'completed' ||
      !['success', 'failure'].includes(run.conclusion) ||
      !matchesRunHead(pr, run) ||
      !positiveId(run.id)
    )
      continue
    const artifacts = await pages(request, `actions/runs/${run.id}/artifacts`, 'artifacts')
    for (const service of allowed) {
      if (found.has(service)) continue
      const key = legacy ? pr.merge_commit_sha.slice(0, 7) : previewKey(pr, service, env)
      const matches = artifacts.filter(artifact => {
        const identity = previewIdentity(artifact, pr.number)
        return (
          identity?.service === service &&
          identity.key === key &&
          artifact.workflow_run?.id === run.id &&
          artifact.workflow_run.head_sha === run.head_sha &&
          Date.parse(artifact.created_at) >= Date.parse(run.run_started_at)
        )
      })
      if (matches.length === 1 && (await successfulBuild(request, run, service)))
        found.set(service, matches[0])
    }
    if (found.size === allowed.length) break
  }
  return found
}

export function githubRequest(repository, token) {
  if (!token) throw new Error('GH_TOKEN is required')
  return async (route, { method = 'GET', body } = {}) => {
    const response = await fetch(`https://api.github.com/repos/${repository}/${route}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000)
    })
    if (!response.ok) throw new Error(`Preview request failed (${response.status})`)
    return response.status === 204 ? null : response.json()
  }
}
