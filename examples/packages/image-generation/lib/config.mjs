import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_OUTPUT_DIR } from './paths.mjs'

export const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-2.1'
export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_IMAGES_PER_CALL = 4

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

export function parseSecretRef(ref) {
  if (typeof ref !== 'string' || !ref.startsWith(SECRET_PREFIX)) return undefined
  const rest = ref.slice(SECRET_PREFIX.length)
  const parts = rest.split('/')
  if (parts.length !== 2) return undefined
  const [provider, name] = parts
  if (!provider || !name || !PROVIDER_RE.test(provider) || !SECRET_NAME_RE.test(name)) return undefined
  if (provider === '.' || provider === '..' || name === '.' || name === '..') return undefined
  return { provider, name }
}

async function readSecretApiKey(homeDir, credentialRef) {
  const parsed = parseSecretRef(credentialRef)
  if (!parsed) return undefined
  const secretPath = join(resolve(homeDir), 'secrets', parsed.provider, parsed.name)
  let raw
  try {
    raw = await readFile(secretPath, 'utf8')
  } catch {
    return undefined
  }
  let parsedJson
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (
    parsedJson &&
    typeof parsedJson === 'object' &&
    parsedJson.kind === 'api-key' &&
    typeof parsedJson.value === 'string' &&
    parsedJson.value.trim().length > 0
  ) {
    return parsedJson.value.trim()
  }
  return undefined
}

async function readActiveProfileName(homeDir, explicitProfile, env = process.env) {
  const chosen = nonEmpty(explicitProfile) ?? nonEmpty(env.AGH_PROFILE)
  if (chosen) return chosen
  try {
    const pointerRaw = await readFile(join(homeDir, 'active-profile'), 'utf8')
    const trimmed = pointerRaw.trim()
    if (trimmed) return trimmed
  } catch {
    // Fall back to default profile names below.
  }
  try {
    const stateRaw = await readFile(join(homeDir, 'state.json'), 'utf8')
    const state = JSON.parse(stateRaw)
    if (state && typeof state.activeProfile === 'string' && state.activeProfile.trim()) {
      return state.activeProfile.trim()
    }
  } catch {
    // Ignore missing state.json.
  }
  return 'default'
}

function selectProfileAccount(accounts, accountLabel) {
  if (!Array.isArray(accounts)) return undefined
  const enabled = accounts.filter(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      entry.enabled !== false &&
      typeof entry.baseUrl === 'string' &&
      entry.baseUrl.trim().length > 0 &&
      typeof entry.credentialRef === 'string',
  )
  if (accountLabel) {
    const lowered = accountLabel.toLowerCase()
    const exact = enabled.find(
      (entry) =>
        (typeof entry.label === 'string' && entry.label.trim().toLowerCase() === lowered) ||
        (typeof entry.accountId === 'string' && entry.accountId.trim().toLowerCase() === lowered) ||
        (typeof entry.route === 'string' && entry.route.trim().toLowerCase() === lowered),
    )
    if (exact) return exact
  }
  const compatible = enabled.find((entry) => entry.id === 'openai-compatible')
  return compatible ?? enabled[0]
}

async function resolveFromAghProfile(config, env) {
  const homeDir = resolveAghHome(config, env)
  if (!isAbsolute(homeDir)) return undefined

  const candidateProfiles = []
  const primary = await readActiveProfileName(homeDir, config.profile, env)
  candidateProfiles.push(primary)
  if (!candidateProfiles.includes('local-dev')) candidateProfiles.push('local-dev')
  if (!candidateProfiles.includes('default')) candidateProfiles.push('default')

  for (const profileName of candidateProfiles) {
    const cfgPath = join(homeDir, 'profiles', profileName, 'configuration.json')
    let parsed
    try {
      parsed = JSON.parse(await readFile(cfgPath, 'utf8'))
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

/**
 * Resolves runtime endpoint, API key, default model, and safety limits.
 * Precedence:
 * 1. Explicit env (`AGNES_IMAGE_API_KEY` + `AGNES_IMAGE_BASE_URL`) or plugin config overrides
 * 2. Configured AGH profile account (`configuration.json` + `secret://` file)
 * Never returns or logs raw secrets inside error messages.
 */
export async function resolveImageGenerationRuntime(pluginConfig = {}, env = process.env) {
  const cfg = pluginConfig && typeof pluginConfig === 'object' ? pluginConfig : {}
  const defaultModel = nonEmpty(env.AGNES_IMAGE_MODEL) ?? nonEmpty(cfg.defaultModel) ?? DEFAULT_IMAGE_MODEL
  const outputDir = nonEmpty(cfg.outputDir) ?? DEFAULT_OUTPUT_DIR
  const timeoutMs =
    typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs)
      ? Math.max(5_000, Math.min(300_000, Math.trunc(cfg.timeoutMs)))
      : DEFAULT_TIMEOUT_MS
  const maxImagesPerCall =
    typeof cfg.maxImagesPerCall === 'number' && Number.isFinite(cfg.maxImagesPerCall)
      ? Math.max(1, Math.min(4, Math.trunc(cfg.maxImagesPerCall)))
      : DEFAULT_MAX_IMAGES_PER_CALL

  const explicitBaseUrl = nonEmpty(env.AGNES_IMAGE_BASE_URL) ?? nonEmpty(cfg.baseUrl)
  const explicitApiKey = nonEmpty(env.AGNES_IMAGE_API_KEY) ?? nonEmpty(env.OPENAI_API_KEY)

  let profileResolved
  if (!explicitApiKey || !explicitBaseUrl) {
    profileResolved = await resolveFromAghProfile(cfg, env)
  }

  const baseUrl = explicitBaseUrl ?? profileResolved?.baseUrl
  const apiKey = explicitApiKey ?? profileResolved?.apiKey

  if (!baseUrl) {
    throw new Error(
      'Image generation endpoint is not configured. Configure an openai-compatible account in AGH or set AGNES_IMAGE_BASE_URL / plugin config baseUrl.',
    )
  }
  if (!apiKey) {
    throw new Error(
      'Image generation API key is unavailable. Ensure your AGH account credential is present or set AGNES_IMAGE_API_KEY.',
    )
  }

  return {
    baseUrl,
    apiKey,
    defaultModel,
    outputDir,
    timeoutMs,
    maxImagesPerCall,
    source: explicitApiKey ? 'env' : (profileResolved?.source ?? 'config'),
    accountLabel: profileResolved?.accountLabel,
  }
}

/**
 * Strips any occurrence of the API key or Bearer header from error text before returning to model/UI.
 */
export function sanitizeErrorMessage(message, apiKey) {
  let text = String(message ?? 'Unknown error')
  if (apiKey && apiKey.length >= 6) {
    text = text.split(apiKey).join('[REDACTED]')
  }
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
  return text.slice(0, 1200)
}
