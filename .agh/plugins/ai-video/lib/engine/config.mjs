import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_VIDEO_MODEL } from './models.mjs'

const SECRET_PREFIX = 'secret://'
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const SECRET_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

export function resolveAghHome(config = {}, env = process.env) {
  const fromConfig = nonEmpty(config.aghHome)
  if (fromConfig) return resolve(fromConfig)
  const fromEnv = nonEmpty(env.AGH_HOME)
  if (fromEnv) return resolve(fromEnv)
  const baseHome = nonEmpty(env.HOME) ?? nonEmpty(env.USERPROFILE) ?? homedir()
  return join(resolve(baseHome), '.agh')
}

function parseSecretRef(ref) {
  if (typeof ref !== 'string' || !ref.startsWith(SECRET_PREFIX)) return undefined
  const parts = ref.slice(SECRET_PREFIX.length).split('/')
  if (parts.length !== 2) return undefined
  const [provider, name] = parts
  if (!provider || !name || !PROVIDER_RE.test(provider) || !SECRET_NAME_RE.test(name)) return undefined
  return { provider, name }
}

async function readSecretApiKey(homeDir, credentialRef) {
  const parsed = parseSecretRef(credentialRef)
  if (!parsed) return undefined
  try {
    const parsedJson = JSON.parse(await readFile(join(resolve(homeDir), 'secrets', parsed.provider, parsed.name), 'utf8'))
    if (parsedJson?.kind === 'api-key' && typeof parsedJson.value === 'string' && parsedJson.value.trim()) {
      return parsedJson.value.trim()
    }
  } catch {
    return undefined
  }
  return undefined
}

async function readActiveProfileName(homeDir, explicitProfile, env) {
  const chosen = nonEmpty(explicitProfile) ?? nonEmpty(env.AGH_PROFILE)
  if (chosen) return chosen
  try {
    const trimmed = (await readFile(join(homeDir, 'active-profile'), 'utf8')).trim()
    if (trimmed) return trimmed
  } catch {
    /* fall through */
  }
  try {
    const state = JSON.parse(await readFile(join(homeDir, 'state.json'), 'utf8'))
    if (typeof state?.activeProfile === 'string' && state.activeProfile.trim()) return state.activeProfile.trim()
  } catch {
    /* fall through */
  }
  return 'default'
}

function selectProfileAccount(accounts, accountLabel) {
  if (!Array.isArray(accounts)) return undefined
  const enabled = accounts.filter(
    (entry) =>
      entry &&
      entry.enabled !== false &&
      typeof entry.baseUrl === 'string' &&
      entry.baseUrl.trim() &&
      typeof entry.credentialRef === 'string',
  )
  if (accountLabel) {
    const lowered = accountLabel.toLowerCase()
    const exact = enabled.find(
      (entry) =>
        entry.label?.trim?.().toLowerCase?.() === lowered ||
        String(entry.accountId || '').toLowerCase() === lowered ||
        String(entry.route || '').toLowerCase() === lowered,
    )
    if (exact) return exact
  }
  return enabled.find((entry) => entry.id === 'openai-compatible') ?? enabled[0]
}

async function resolveFromAghProfile(config, env) {
  const homeDir = resolveAghHome(config, env)
  if (!isAbsolute(homeDir)) return undefined
  const names = []
  names.push(await readActiveProfileName(homeDir, config.profile, env))
  for (const extra of ['local-dev', 'default']) if (!names.includes(extra)) names.push(extra)
  for (const profileName of names) {
    let parsed
    try {
      parsed = JSON.parse(await readFile(join(homeDir, 'profiles', profileName, 'configuration.json'), 'utf8'))
    } catch {
      continue
    }
    const account = selectProfileAccount(parsed?.accounts, nonEmpty(config.accountLabel))
    if (!account) continue
    const apiKey = await readSecretApiKey(homeDir, account.credentialRef)
    if (!apiKey) continue
    return {
      baseUrl: account.baseUrl.trim(),
      apiKey,
      accountLabel: typeof account.label === 'string' ? account.label : account.accountId,
      profile: profileName,
      source: `agh-profile:${profileName}`,
    }
  }
  return undefined
}

export async function resolveVideoGenerationRuntime(pluginConfig = {}, env = process.env) {
  const cfg = pluginConfig && typeof pluginConfig === 'object' ? pluginConfig : {}
  const defaultModel = nonEmpty(env.AGNES_VIDEO_MODEL) ?? nonEmpty(cfg.defaultModel) ?? DEFAULT_VIDEO_MODEL
  const timeoutMs =
    typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs)
      ? Math.max(30_000, Math.min(600_000, Math.trunc(cfg.timeoutMs)))
      : 600_000
  const pollIntervalMs =
    typeof cfg.pollIntervalMs === 'number' && Number.isFinite(cfg.pollIntervalMs)
      ? Math.max(1_000, Math.min(20_000, Math.trunc(cfg.pollIntervalMs)))
      : 5_000
  const explicitBaseUrl = nonEmpty(env.AGNES_VIDEO_BASE_URL) ?? nonEmpty(env.AGNES_IMAGE_BASE_URL) ?? nonEmpty(cfg.baseUrl)
  const explicitApiKey = nonEmpty(env.AGNES_VIDEO_API_KEY) ?? nonEmpty(env.AGNES_IMAGE_API_KEY) ?? nonEmpty(env.OPENAI_API_KEY)
  let profileResolved
  if (!explicitApiKey || !explicitBaseUrl) profileResolved = await resolveFromAghProfile(cfg, env)
  const baseUrl = explicitBaseUrl ?? profileResolved?.baseUrl
  const apiKey = explicitApiKey ?? profileResolved?.apiKey
  if (!baseUrl) throw new Error('Video generation endpoint is not configured. Set an openai-compatible AGH account or AGNES_VIDEO_BASE_URL.')
  if (!apiKey) throw new Error('Video generation API key is unavailable. Check the AGH account credential or set AGNES_VIDEO_API_KEY.')
  return {
    baseUrl,
    apiKey,
    defaultModel,
    timeoutMs,
    pollIntervalMs,
    source: explicitApiKey ? 'env' : (profileResolved?.source ?? 'config'),
    accountLabel: profileResolved?.accountLabel,
  }
}

export function sanitizeErrorMessage(message, apiKey) {
  let text = String(message ?? 'Unknown error')
  if (apiKey && apiKey.length >= 6) text = text.split(apiKey).join('[REDACTED]')
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
  return text.slice(0, 1200)
}
