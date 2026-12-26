import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  availablePreviews,
  githubRequest,
  matchesRunHead,
  pages,
  positiveId,
  previewIdentity,
  previewRuns,
  previewTargets,
  services,
  shaPattern,
  successfulBuild,
  workflowPath
} from './lib/extension-preview.mjs'

const marker = /^<!-- noir-extension-preview:(\d+):(\d+) -->/
const previewTarget = (pr, repository) =>
  pr.base?.repo?.full_name?.toLowerCase() === repository.toLowerCase() &&
  /^(main|release\/.+)$/.test(pr.base?.ref)

async function associatedPullRequests(request, run, repository) {
  if (run.pull_requests?.length) return run.pull_requests
  const byCommit = await pages(request, `commits/${run.head_sha}/pulls`)
  if (byCommit.length) return byCommit

  // GitHub can omit both associations for fork runs; require a unique, exact open PR.
  const owner = run.head_repository.owner?.login
  if (!/^[A-Za-z0-9-]+$/.test(owner || '') || !run.head_branch) return []
  const query = new URLSearchParams({ state: 'open', head: `${owner}:${run.head_branch}` })
  const matches = (await pages(request, `pulls?${query}`)).filter(
    pr =>
      pr.state === 'open' &&
      pr.head?.ref === run.head_branch &&
      matchesRunHead(pr, run) &&
      previewTarget(pr, repository)
  )
  return matches.length === 1 ? matches : []
}

function commentBody(repository, run, pr, previews, legacy) {
  const root = `https://github.com/${repository}`
  const targets = legacy ? ['legacy'] : previewTargets(pr)
  const utc = date => new Date(date).toISOString().replace('.000Z', ' UTC')
  const lines = [
    `<!-- noir-extension-preview:${run.id}:${run.run_attempt} -->`,
    '## Extension preview',
    '',
    `PR commit: [\`${run.head_sha.slice(0, 7)}\`](${root}/commit/${run.head_sha})`,
    `Extension CI: [${run.id}, attempt ${run.run_attempt}](${root}/actions/runs/${run.id}/attempts/${run.run_attempt})`,
    '',
    '| Services | Package | Built | Expires |',
    '| --- | --- | --- | --- |'
  ]
  for (const service of legacy ? targets : services) {
    const artifact = previews.get(service)
    const label = legacy ? 'Preview' : service === 'production' ? 'Production' : 'Staging'
    if (artifact) {
      const url = `${root}/actions/runs/${artifact.workflow_run.id}/artifacts/${artifact.id}`
      lines.push(
        `| ${label} | [Download ZIP](${url}) | ${utc(artifact.created_at)} | ${utc(artifact.expires_at)} |`
      )
    } else if (targets.includes(service)) {
      const status =
        run.status !== 'completed'
          ? 'building'
          : run.conclusion === 'success'
            ? 'unavailable or expired'
            : run.conclusion
      lines.push(`| ${label} | **${status}** | - | - |`)
    }
  }
  lines.push(
    '',
    'GitHub sign-in and repository access are required. Each preview supports runtime Mainnet/Testnet Mode.'
  )
  if (pr.head.repo.full_name !== pr.base.repo.full_name)
    lines.push(
      'Unofficial fork build. Use a separate browser profile and a test wallet; never import a real recovery phrase.'
    )
  return `${lines.join('\n')}\n`
}

export async function reportExtensionPreview({
  repository,
  runId,
  runAttempt,
  eventAction = 'completed',
  request,
  env = process.env
}) {
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') ||
    !positiveId(runId) ||
    !positiveId(runAttempt)
  )
    throw new Error('Invalid preview identity')
  // Refetch authoritative data rather than trusting PR-controlled files or artifact contents.
  const run = await request(`actions/runs/${runId}`)
  if (
    run?.id !== runId ||
    run.repository?.full_name?.toLowerCase() !== repository.toLowerCase() ||
    run.path !== workflowPath ||
    run.event !== 'pull_request' ||
    !shaPattern.test(run.head_sha) ||
    !positiveId(run.head_repository?.id)
  ) {
    throw new Error('Expected a wallet verification PR run from this repository')
  }
  if (run.run_attempt !== runAttempt || run.display_title === 'Skip extension preview') return []
  if (
    !['requested', 'queued', 'in_progress', 'completed', 'waiting', 'pending'].includes(run.status)
  )
    throw new Error('Invalid run status')
  if (
    run.status === 'completed' &&
    ![
      'success',
      'failure',
      'cancelled',
      'timed_out',
      'action_required',
      'neutral',
      'skipped',
      'startup_failure',
      'stale'
    ].includes(run.conclusion)
  ) {
    throw new Error('Invalid build conclusion')
  }
  if (!Array.isArray(run.pull_requests)) throw new Error('Invalid build PR response')
  const associated = await associatedPullRequests(request, run, repository)
  const updated = []
  for (const number of new Set(associated.map(pr => pr.number))) {
    if (!positiveId(number)) throw new Error('Invalid associated PR number')
    const pr = await request(`pulls/${number}`)
    if (
      pr.number !== number ||
      pr.state !== 'open' ||
      !matchesRunHead(pr, run) ||
      !previewTarget(pr, repository)
    )
      continue
    const comments = await pages(request, `issues/${number}/comments`)
    const own = comments.filter(
      comment =>
        comment.user?.login === 'github-actions[bot]' &&
        comment.user.type === 'Bot' &&
        marker.test(comment.body)
    )
    const newer = own.some(comment => {
      const [, id, attempt] = marker.exec(comment.body)
      return Number(id) > runId || (Number(id) === runId && Number(attempt) > runAttempt)
    })
    if (newer) continue
    // A newer run may exist before its requested-event reporter creates a comment.
    const runs = await previewRuns(request, run.head_sha)
    const sources = [run]
    let newerRun = false
    for (const other of runs) {
      if (
        other.id === runId ||
        !matchesRunHead(pr, other) ||
        other.repository?.full_name?.toLowerCase() !== repository.toLowerCase()
      )
        continue
      const otherPrs = await associatedPullRequests(request, other, repository)
      if (otherPrs.some(associatedPr => associatedPr.number === number)) {
        if (other.id > runId) {
          newerRun = true
          break
        }
        if (pr.head.repo.full_name === pr.base.repo.full_name) sources.push(other)
      }
    }
    if (newerRun) continue
    const legacy = run.display_title !== `Extension preview for PR #${number}`
    const previews = await availablePreviews(request, pr, legacy ? [run] : sources, env, legacy)
    const existing = own[0]
    const body = commentBody(repository, run, pr, previews, legacy)
    if (existing?.body === body && run.status !== 'completed') continue
    // A push while inventorying artifacts must not advertise an old commit as current.
    const current = await request(`pulls/${number}`)
    if (
      current.state !== 'open' ||
      !matchesRunHead(current, run) ||
      current.base?.ref !== pr.base.ref ||
      current.base?.sha !== pr.base.sha ||
      current.merge_commit_sha !== pr.merge_commit_sha
    )
      continue
    if (existing?.body !== body) {
      if (existing) {
        if (!positiveId(existing.id)) throw new Error('Invalid preview comment ID')
        await request(`issues/comments/${existing.id}`, { method: 'PATCH', body: { body } })
      } else {
        await request(`issues/${number}/comments`, { method: 'POST', body: { body } })
      }
      updated.push(number)
    }
    if (previews.size && run.status === 'completed' && eventAction === 'completed') {
      await retainPreviewArtifacts({ request, run, repository, prNumber: number })
    }
  }
  return updated
}

async function retainPreviewArtifacts({ request, run, repository, prNumber }) {
  const all = await pages(request, 'actions/artifacts', 'artifacts')
  const candidates = new Map([...services, 'legacy'].map(service => [service, []]))
  for (const artifact of all) {
    const identity = previewIdentity(artifact, prNumber)
    if (
      !identity ||
      !positiveId(artifact.workflow_run?.id) ||
      !shaPattern.test(artifact.workflow_run.head_sha)
    )
      continue
    candidates.get(identity.service).push(artifact)
  }
  for (const [service, artifacts] of candidates) {
    if (artifacts.length <= 2) continue
    artifacts.sort(
      (left, right) =>
        Date.parse(right.created_at) - Date.parse(left.created_at) || right.id - left.id
    )
    let kept = 0
    for (const artifact of artifacts) {
      const source =
        artifact.workflow_run.id === run.id
          ? run
          : await request(`actions/runs/${artifact.workflow_run.id}`)
      if (
        source?.id !== artifact.workflow_run.id ||
        source.path !== workflowPath ||
        source.event !== 'pull_request' ||
        source.repository?.full_name?.toLowerCase() !== repository.toLowerCase() ||
        source.status !== 'completed' ||
        source.head_repository?.id !== run.head_repository.id ||
        source.head_sha !== artifact.workflow_run.head_sha ||
        !Number.isFinite(Date.parse(source.run_started_at)) ||
        Date.parse(artifact.created_at) < Date.parse(source.run_started_at) ||
        !Array.isArray(source.pull_requests)
      )
        continue
      const associated = source.pull_requests.length
        ? source.pull_requests
        : await pages(request, `commits/${source.head_sha}/pulls`)
      if (!associated.some(pr => pr.number === prNumber)) continue
      if (!(await successfulBuild(request, source, service))) continue
      if (++kept > 2) await request(`actions/artifacts/${artifact.id}`, { method: 'DELETE' })
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const env = process.env
    if (env.GITHUB_EVENT_NAME !== 'workflow_run' || env.GITHUB_REF !== 'refs/heads/main') {
      throw new Error('Preview comments must run from the trusted main workflow')
    }
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    if (
      !['requested', 'completed'].includes(event.action) ||
      event.action !== env.PREVIEW_EVENT_ACTION ||
      event.workflow_run?.id !== Number(env.PREVIEW_RUN_ID) ||
      event.workflow_run.run_attempt !== Number(env.PREVIEW_RUN_ATTEMPT)
    ) {
      throw new Error('Preview run does not match the workflow event')
    }
    const updated = await reportExtensionPreview({
      repository: env.GITHUB_REPOSITORY,
      runId: Number(env.PREVIEW_RUN_ID),
      runAttempt: Number(env.PREVIEW_RUN_ATTEMPT),
      eventAction: event.action,
      request: githubRequest(env.GITHUB_REPOSITORY, env.GH_TOKEN)
    })
    console.log(`Updated preview downloads on ${updated.length} PR(s)`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Preview comment failed')
    process.exitCode = 1
  }
}
