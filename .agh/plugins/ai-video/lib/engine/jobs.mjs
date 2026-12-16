import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { arkTasksUrl, buildVideoRequest, extractVideoResult, isSuccessStatus, isTerminalStatus, responsesUrl } from './wire.mjs'

function authHeaders(apiKey) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`,
  }
}

async function readError(response, apiKey) {
  const text = await response.text()
  const compact = text.replace(/\s+/g, ' ').slice(0, 500)
  const message = `Video relay HTTP ${response.status}: ${compact}`
  return apiKey ? message.split(apiKey).join('[REDACTED]') : message
}

export async function submitVideoJob(raw, runtime, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  const built = buildVideoRequest({ ...raw, model: raw.model || runtime.defaultModel })
  const url = built.transport === 'ark' ? arkTasksUrl(runtime.baseUrl) : responsesUrl(runtime.baseUrl)
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: authHeaders(runtime.apiKey),
    body: JSON.stringify(built.body),
    signal: options.signal,
  })
  if (!response.ok) throw new Error(await readError(response, runtime.apiKey))
  const payload = await response.json()
  const taskId = payload?.id || payload?.task_id
  if (!taskId) throw new Error('Video relay did not return a task id')
  return { taskId: String(taskId), request: built }
}

export async function pollVideoJob(task, runtime, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  const transport = task.transport || task.request?.transport || 'responses'
  let response
  if (transport === 'ark') {
    response = await fetchImpl(`${arkTasksUrl(runtime.baseUrl)}/${encodeURIComponent(task.taskId)}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${runtime.apiKey}` },
      signal: options.signal,
    })
  } else {
    response = await fetchImpl(responsesUrl(runtime.baseUrl), {
      method: 'POST',
      headers: authHeaders(runtime.apiKey),
      body: JSON.stringify({ model: task.queryModel || task.request?.queryModel, input: task.taskId }),
      signal: options.signal,
    })
  }
  if (!response.ok) throw new Error(await readError(response, runtime.apiKey))
  const payload = await response.json()
  const extracted = extractVideoResult(payload)
  return { ...extracted, payload, done: isTerminalStatus(extracted.status), ok: isSuccessStatus(extracted.status) }
}

export async function downloadRemoteFile(url, filePath, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  let response = await fetchImpl(url, { method: 'GET', headers: options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}, signal: options.signal })
  if (!response.ok) {
    response = await fetchImpl(url, { method: 'GET', signal: options.signal })
  }
  if (!response.ok) throw new Error(`Video download HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, bytes)
  return bytes
}

export async function generateVideo(raw, runtime, options = {}) {
  const submitted = await submitVideoJob(raw, runtime, options)
  const started = Date.now()
  const timeoutMs = options.timeoutMs ?? runtime.timeoutMs ?? 600_000
  const interval = options.pollIntervalMs ?? runtime.pollIntervalMs ?? 5_000
  let last
  while (Date.now() - started < timeoutMs) {
    if (options.signal?.aborted) throw new Error('Video generation was cancelled')
    last = await pollVideoJob(
      { taskId: submitted.taskId, transport: submitted.request.transport, queryModel: submitted.request.queryModel },
      runtime,
      options,
    )
    options.onProgress?.(last)
    if (last.done) break
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  if (!last?.done) throw new Error('Video generation timed out')
  if (!last.ok) throw new Error(`Video generation ${last.status || 'failed'}`)
  if (!last.videoUrl) throw new Error('Video generation finished without a file URL')
  return { ...submitted, result: last }
}
