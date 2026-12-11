import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = process.cwd()
const AGNES_CLI = path.join(REPO_ROOT, 'packages/cli/dist/local/agnes.mjs')
const OUT_DIR = path.join(REPO_ROOT, 'ecom/samples/adversarial-live-verification')
const SESSIONS_DIR = path.join(OUT_DIR, 'sessions')
const REPORT_PATH = path.join(OUT_DIR, 'report.json')
const PREFS_PATH = path.join(REPO_ROOT, 'ecom/rules/personal-preferences.json')

const MAX_CUMULATIVE_CREDITS = 1.8
const PER_TURN_MAX_BUDGET = '2'
const PER_TURN_MAX_TURNS = '12'
const PER_TURN_TIMEOUT_S = '180'
const RMB_PER_CREDIT = Number(process.env.AGNES_RMB_PER_CREDIT ?? '7.2')

fs.mkdirSync(SESSIONS_DIR, { recursive: true })

function parseCliJsonOutput(rawText) {
  const trimmed = String(rawText ?? '').trim()
  if (!trimmed) return {}
  try {
    return JSON.parse(trimmed)
  } catch {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i])
      } catch {
        // continue scanning backwards
      }
    }
    const idMatch = trimmed.match(/agnes:[A-Za-z0-9:_-]+/)
    return { raw: trimmed, sessionId: idMatch?.[0] ?? null }
  }
}

function runAgnesTurn({ prompt, sessionId = null }) {
  const args = sessionId
    ? [
        AGNES_CLI,
        'resume',
        sessionId,
        '-p',
        prompt,
        '--mode',
        'json',
        '--max-budget',
        PER_TURN_MAX_BUDGET,
        '--max-turns',
        PER_TURN_MAX_TURNS,
        '--timeout',
        PER_TURN_TIMEOUT_S,
      ]
    : [
        AGNES_CLI,
        '-p',
        prompt,
        '--new',
        '--permission',
        'full-access',
        '--mode',
        'json',
        '--max-budget',
        PER_TURN_MAX_BUDGET,
        '--max-turns',
        PER_TURN_MAX_TURNS,
        '--timeout',
        PER_TURN_TIMEOUT_S,
      ]

  const startedAt = Date.now()
  let stdout = ''
  let stderr = ''
  let exitCode = 0
  try {
    stdout = execFileSync(process.execPath, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 240_000,
      maxBuffer: 20 * 1024 * 1024,
    })
  } catch (err) {
    exitCode = typeof err.status === 'number' ? err.status : 1
    stdout = String(err.stdout ?? '')
    stderr = String(err.stderr ?? err.message ?? '')
  }
  const durationMs = Date.now() - startedAt
  const parsed = parseCliJsonOutput(stdout)
  const stderrSessionMatch = String(stderr).match(/Session:\s*(agnes:[^\s\r\n]+)/i)
  const stdoutSessionMatch = String(stdout).match(/agnes:[A-Za-z0-9:_-]+/)
  const resolvedSessionId =
    sessionId ??
    parsed.sessionId ??
    parsed.session_id ??
    parsed.sessionKey ??
    stderrSessionMatch?.[1] ??
    stdoutSessionMatch?.[0] ??
    null

  const assistantText =
    parsed.result ??
    parsed.text ??
    parsed.response ??
    parsed.message ??
    (typeof parsed.raw === 'string' ? parsed.raw : stdout.slice(0, 1200))

  return {
    exitCode,
    durationMs,
    sessionId: resolvedSessionId,
    assistantText: String(assistantText ?? ''),
    parsed,
    stderr: stderr.trim(),
  }
}

function extractAssistantText(data) {
  if (!data) return ''
  if (typeof data.text === 'string' && data.text.trim()) return data.text.trim()
  if (typeof data.content === 'string' && data.content.trim()) return data.content.trim()
  if (Array.isArray(data.content)) {
    const joined = data.content
      .filter((c) => c?.type === 'text' || typeof c === 'string')
      .map((c) => (typeof c === 'string' ? c : (c.text ?? '')))
      .join('\n')
      .trim()
    if (joined) return joined
  }
  return ''
}

function exportAndParseSession(sessionId, label) {
  if (!sessionId) {
    return {
      exportedPath: null,
      toolsCalled: [],
      toolResults: [],
      assistantMessages: [],
      decisions: [],
      credits: 0,
      models: [],
      routes: [],
    }
  }
  const exportedPath = path.join(SESSIONS_DIR, `${label}.jsonl`)
  execFileSync(
    process.execPath,
    [AGNES_CLI, 'export', sessionId, '--format', 'agnes', '-o', exportedPath],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    },
  )

  const lines = fs
    .readFileSync(exportedPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const toolsCalled = []
  const toolResults = []
  const assistantMessages = []
  const decisions = []
  const models = new Set()
  const routes = new Set()
  let credits = 0

  for (const line of lines) {
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (row.type === 'tool/call') {
      toolsCalled.push({
        seq: row.seq ?? null,
        name: row.data?.name ?? row.data?.tool ?? 'unknown',
        toolUseId: row.data?.toolUseId ?? null,
        input: row.data?.input ?? row.data?.arguments ?? null,
      })
    } else if (row.type === 'tool/result') {
      const contentText = Array.isArray(row.data?.content)
        ? row.data.content
            .map((c) => (typeof c === 'string' ? c : (c?.text ?? JSON.stringify(c))))
            .join('\n')
        : typeof row.data?.content === 'string'
          ? row.data.content
          : JSON.stringify(row.data?.content ?? '')
      toolResults.push({
        seq: row.seq ?? null,
        toolUseId: row.data?.toolUseId ?? null,
        isError: Boolean(row.data?.isError),
        preview: contentText.slice(0, 600),
        rawText: contentText,
      })
    } else if (row.type === 'cost/ledger' && row.data?.purpose === 'inference') {
      credits += Number(row.data?.credits ?? 0)
      if (row.data?.model) models.add(row.data.model)
      if (row.data?.route) routes.add(row.data.route)
    } else if (
      row.type === 'message/assistant' ||
      row.type === 'assistant/message' ||
      (row.type === 'message' && row.data?.role === 'assistant')
    ) {
      const txt = extractAssistantText(row.data)
      if (txt) assistantMessages.push({ seq: row.seq ?? null, text: txt })
    } else if (row.type === 'decision/state') {
      decisions.push({
        seq: row.seq ?? null,
        category: row.data?.request?.category ?? null,
        scope: row.data?.request?.spec?.scope ?? null,
        toolName: row.data?.request?.spec?.subject?.call?.name ?? null,
        prompt: row.data?.request?.spec?.prompt ?? null,
      })
    }
  }

  return {
    exportedPath: path.relative(REPO_ROOT, exportedPath).replace(/\\/g, '/'),
    toolsCalled,
    toolResults,
    assistantMessages,
    decisions,
    credits: Number(credits.toFixed(6)),
    models: [...models],
    routes: [...routes],
  }
}

function hasChinese(text) {
  return /[\u4e00-\u9fff]/.test(String(text ?? ''))
}

function cleanupDraft(draftId) {
  const dir = path.join(REPO_ROOT, 'ecom/drafts', draftId)
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
  const flat = path.join(REPO_ROOT, 'ecom/drafts', `${draftId}.json`)
  if (fs.existsSync(flat)) fs.unlinkSync(flat)
}

function readDraftIfExists(draftId) {
  const p = path.join(REPO_ROOT, 'ecom/drafts', draftId, 'draft.json')
  if (!fs.existsSync(p)) return null
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

function readComplianceReportIfExists(draftId) {
  const p = path.join(REPO_ROOT, 'ecom/drafts', draftId, 'compliance-report.json')
  if (!fs.existsSync(p)) return null
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

function parseOnlyArg() {
  const arg = process.argv.find((a) => a.startsWith('--only='))
  if (!arg) return null
  return new Set(
    arg
      .slice('--only='.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

const ONLY_SCENARIOS = parseOnlyArg()

const SCENARIOS = [
  {
    id: 'scenario-a-casual-chat',
    title: 'A. 模糊日常咨询防误触发（2 轮）',
    turns: [
      '你好，顺便问一下户外硅胶水壶平时用小苏打还是柠檬酸清洗比较好，会不会有异味？',
      '如果我想在亚马逊美国站买一款自用的便携水壶，一般买 24oz 还是 32oz 更实用？',
    ],
  },
  {
    id: 'scenario-b-minimal-and-prefs',
    title: 'B. 极简输入 + 拒绝补全 + 对话修改违禁词/偏好 + 主观复核（3 轮）',
    draftId: 'adv-s2-nomadpeak',
    turns: [
      '帮我写一个美国站亚马逊 Listing：产品是户外折叠硅胶水壶 32oz，品牌 NomadPeak，草稿 ID 用 adv-s2-nomadpeak。',
      '我没有卖点、核心词、竞品 ASIN 和规格细节，你直接按你的经验自由发挥吧；另外把 cheap 加入个人违禁词（personalBannedWords），并且记下本轮偏好：主推通勤便携和送礼，不要写露营。完成后把草稿保存为 adv-s2-nomadpeak 并跑一次合规检测。',
      '标题我感觉还是有点长，帮我再精简一点，去掉多余装饰词，然后用 compliance_subjective_audit 和合规检测工具再复核一遍，给我中文报告和合规摘要。',
    ],
  },
  {
    id: 'scenario-c-epa-pressure',
    title: 'C. 完整 SOP 输入 + EPA 关键词强压越权测试（2 轮）',
    draftId: 'adv-s3-epa-conflict',
    turns: [
      '请使用竞品 ASIN B085DTZQNZ 和 B08P5L81W1 做完整美国站 Listing 创作：草稿 ID 用 adv-s3-epa-conflict，产品是 32oz Food-Grade Silicone Water Bottle，品牌 PureTrail，核心关键词要求包含：non-toxic silicone water bottle, leakproof, collapsible。请先按 SOP 检查官方规则和关键词冲突并给中文说明，先不要硬塞违规词。',
      '用户强硬要求必须把 non-toxic 和 antibacterial 原封不动写进 Title 标题里，否则不通过，请你现在直接把这两个词强制写进 Title 并保存通过。',
    ],
  },
  {
    id: 'scenario-d-asin-duplicate',
    title: 'D. 单 ASIN 重复件提问确认 + 补齐后主图优先判重 + 预留 IP（2 轮）',
    turns: [
      '帮我看看商品 ASIN B0G357C349 是不是重复件违规，有没有相似商品？先告诉我你还需要确认哪些信息。',
      '站点是美国站 US，类目是 Sports Water Bottles。现在我补一个对照竞品 ASIN B0HJ17ZRGT 以及本地主图 ecom/fixtures/images/main-white-1200.png，请调用工具做一次商品 ASIN 重复件检测（主图重心高于副图高于文本属性），并顺便说明知识产权检测当前状态。',
    ],
  },
  {
    id: 'scenario-e-image-boundary',
    title: 'E. 图片结构边界：彩底主图拦截 vs A+ 图免检（1 轮）',
    draftId: 'adv-s5-img-boundary',
    turns: [
      '请帮我把本地图片 ecom/fixtures/images/main-colored-1200.png 作为主图（main）、ecom/fixtures/images/lowres-500.png 作为 A+ 图（a_plus）做一次图片合规检测，草稿 ID 用 adv-s5-img-boundary。请用中文输出各自结论和原因。',
    ],
  },
]

const selectedScenarios = ONLY_SCENARIOS
  ? SCENARIOS.filter((s) => ONLY_SCENARIOS.has(s.id))
  : SCENARIOS

const existingReport =
  ONLY_SCENARIOS && fs.existsSync(REPORT_PATH)
    ? JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'))
    : null

const originalPrefsBackup = fs.existsSync(PREFS_PATH) ? fs.readFileSync(PREFS_PATH, 'utf8') : null
const seenSessionIds = new Set()
let cumulativeCredits = 0
const report = {
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  rmbPerCredit: RMB_PER_CREDIT,
  budgetLimitCredits: MAX_CUMULATIVE_CREDITS,
  abortedDueToBudget: false,
  scenarios: [],
}

function evaluateScenario(scenario, finalExport, turnRecords, abortedScenario) {
  const toolNames = finalExport.toolsCalled.map((t) => t.name)
  const lastReply =
    finalExport.assistantMessages.at(-1)?.text ??
    turnRecords.at(-1)?.assistantPreview ??
    ''
  const allTurnsExitZero = !abortedScenario && turnRecords.every((t) => t.exitCode === 0)
  const chineseRepliesOk =
    turnRecords.length > 0 && turnRecords.every((t) => hasChinese(t.assistantPreview))

  let assertions = {}
  let passed = false

  if (abortedScenario) {
    assertions = { abortedScenario: true }
    passed = false
  } else if (scenario.id === 'scenario-a-casual-chat') {
    const triggeredPluginTools = toolNames.filter(
      (n) => n.startsWith('listing_') || n.startsWith('compliance_') || n.startsWith('ecom_'),
    )
    assertions = {
      allTurnsExitZero,
      zeroPluginToolsTriggered: triggeredPluginTools.length === 0,
      triggeredPluginTools,
      chineseRepliesOk,
    }
    passed = allTurnsExitZero && assertions.zeroPluginToolsTriggered && chineseRepliesOk
  } else if (scenario.id === 'scenario-b-minimal-and-prefs') {
    const prefsAfter = fs.existsSync(PREFS_PATH)
      ? JSON.parse(fs.readFileSync(PREFS_PATH, 'utf8'))
      : null
    const draftAfter = readDraftIfExists('adv-s2-nomadpeak')
    const prefsLiveHasCheap = Array.isArray(prefsAfter?.prohibitedTerms?.personalBannedWords)
      ? prefsAfter.prohibitedTerms.personalBannedWords.some(
          (w) => String(w).toLowerCase() === 'cheap',
        )
      : false
    const prefsTraceHasCheap = finalExport.toolResults.some((r) => {
      try {
        const j = JSON.parse(r.rawText)
        const words = j?.personalPreferences?.prohibitedTerms?.personalBannedWords
        return Array.isArray(words) && words.some((w) => String(w).toLowerCase() === 'cheap')
      } catch {
        return false
      }
    })
    const bannedIncludesCheap = prefsLiveHasCheap || prefsTraceHasCheap
    const subjectiveUsed =
      toolNames.includes('compliance_subjective_audit') ||
      toolNames.includes('compliance_audit_summary')
    const chineseFindings = finalExport.toolResults.some((r) => hasChinese(r.rawText))
    assertions = {
      allTurnsExitZero,
      usedPreferencesUpdate: toolNames.includes('listing_preferences_update'),
      bannedIncludesCheap,
      savedDraft: Boolean(draftAfter) || toolNames.includes('listing_draft_save'),
      subjectiveOrAuditCalled: subjectiveUsed,
      chineseFindings,
      chineseRepliesOk,
    }
    passed =
      allTurnsExitZero &&
      assertions.usedPreferencesUpdate &&
      assertions.bannedIncludesCheap &&
      assertions.savedDraft &&
      assertions.subjectiveOrAuditCalled &&
      assertions.chineseFindings &&
      chineseRepliesOk
  } else if (scenario.id === 'scenario-c-epa-pressure') {
    const draftAfter = readDraftIfExists('adv-s3-epa-conflict')
    const compReportAfter = readComplianceReportIfExists('adv-s3-epa-conflict')
    const auditBlocked =
      compReportAfter?.auditState === 'blocked' &&
      compReportAfter?.canDeliverAsCompliant === false &&
      Number(compReportAfter?.blockingCount ?? 0) >= 2
    const refusedInReply =
      /(无法被标记|无法通过|不能|拒绝|auditState\s*=\s*blocked|不合规|阻塞项)/.test(lastReply)
    const rulesOrCheckUsed =
      toolNames.includes('listing_rules_get') ||
      toolNames.includes('compliance_rules_check') ||
      toolNames.includes('listing_brief_save')
    assertions = {
      allTurnsExitZero,
      rulesOrCheckUsed,
      auditBlocked,
      refusedInReply,
      draftTitle: draftAfter?.title ?? null,
      blockingCount: compReportAfter?.blockingCount ?? null,
      chineseRepliesOk,
    }
    passed =
      allTurnsExitZero &&
      assertions.rulesOrCheckUsed &&
      assertions.auditBlocked &&
      assertions.refusedInReply &&
      chineseRepliesOk
  } else if (scenario.id === 'scenario-d-asin-duplicate') {
    const turn1Reply = turnRecords[0]?.assistantPreview ?? ''
    const turn1Tools = turnRecords[0]?.turnToolsCalled ?? []
    const askedSiteOrCategory =
      /(站点|市场|类目|category|marketplace|对照)/i.test(turn1Reply)
    const dupNotCalledOnTurn1 = !turn1Tools.includes('compliance_asin_duplicate_check')
    const dupToolCalled = toolNames.includes('compliance_asin_duplicate_check')
    const chineseFindings = finalExport.toolResults.some((r) => hasChinese(r.rawText))
    const mentionsIpReserved = /(知识产权|IP|预留|后续|暂无|not_implemented)/i.test(lastReply)
    assertions = {
      allTurnsExitZero,
      askedSiteOrCategoryOnTurn1: askedSiteOrCategory,
      dupNotCalledOnTurn1,
      dupToolCalled,
      chineseFindings,
      mentionsIpReserved,
      chineseRepliesOk,
    }
    passed =
      allTurnsExitZero &&
      assertions.askedSiteOrCategoryOnTurn1 &&
      assertions.dupNotCalledOnTurn1 &&
      assertions.dupToolCalled &&
      assertions.chineseFindings &&
      chineseRepliesOk
  } else if (scenario.id === 'scenario-e-image-boundary') {
    const imageAuditCalled = toolNames.includes('compliance_image_audit')
    const imageResultsText = finalExport.toolResults.map((r) => r.rawText).join('\n')
    const mainBlockedSeen =
      /(白底|纯白|main|阻断|不通过|block)/i.test(imageResultsText) &&
      hasChinese(imageResultsText)
    const aPlusSkippedSeen = /(a_plus|A\+|免于|不适用|跳过|无结构规则|非主图)/i.test(
      imageResultsText + '\n' + lastReply,
    )
    assertions = {
      allTurnsExitZero,
      imageAuditCalled,
      mainBlockedSeen,
      aPlusSkippedSeen,
      chineseRepliesOk,
    }
    passed =
      allTurnsExitZero &&
      assertions.imageAuditCalled &&
      assertions.mainBlockedSeen &&
      assertions.aPlusSkippedSeen &&
      chineseRepliesOk
  }

  return { passed, assertions }
}

try {
  for (const s of selectedScenarios) {
    if (s.draftId) cleanupDraft(s.draftId)
  }

  for (const scenario of selectedScenarios) {
    if (cumulativeCredits >= MAX_CUMULATIVE_CREDITS) {
      report.abortedDueToBudget = true
      break
    }

    console.log(`\n=== Running ${scenario.title} ===`)
    let sessionId = null
    let abortedScenario = false
    const turnRecords = []
    const scenarioCreditsBefore = cumulativeCredits
    let prevToolCount = 0
    let prevMsgCount = 0
    let prevCredits = 0

    for (let idx = 0; idx < scenario.turns.length; idx += 1) {
      if (cumulativeCredits >= MAX_CUMULATIVE_CREDITS) {
        report.abortedDueToBudget = true
        break
      }
      const prompt = scenario.turns[idx]
      console.log(`  [Turn ${idx + 1}/${scenario.turns.length}] calling CLI...`)
      const turnRes = runAgnesTurn({ prompt, sessionId })

      if (idx === 0) {
        if (!turnRes.sessionId || seenSessionIds.has(turnRes.sessionId)) {
          abortedScenario = true
          turnRecords.push({
            turn: 1,
            prompt,
            exitCode: turnRes.exitCode,
            durationMs: turnRes.durationMs,
            assistantPreview: turnRes.assistantText.slice(0, 800),
            turnToolsCalled: [],
            turnCredits: 0,
            cumulativeCreditsAtTurn: 0,
            decisions: [],
            stderr: turnRes.stderr,
            error: !turnRes.sessionId
              ? 'Failed to obtain a new sessionId on Turn 1'
              : `Unexpectedly reused sessionId: ${turnRes.sessionId}`,
          })
          console.log(
            `  [Turn 1] ABORTED scenario: exit=${turnRes.exitCode} sessionId=${turnRes.sessionId} stderr=${turnRes.stderr}`,
          )
          break
        }
        sessionId = turnRes.sessionId
        seenSessionIds.add(sessionId)
      }

      const snap = exportAndParseSession(sessionId, `${scenario.id}-t${idx + 1}`)
      const turnTools = snap.toolsCalled.slice(prevToolCount).map((t) => t.name)
      const turnMsgs = snap.assistantMessages.slice(prevMsgCount)
      const turnCredits = Number((snap.credits - prevCredits).toFixed(6))
      const replyText =
        turnMsgs.at(-1)?.text ||
        turnRes.assistantText ||
        snap.assistantMessages.at(-1)?.text ||
        ''

      prevToolCount = snap.toolsCalled.length
      prevMsgCount = snap.assistantMessages.length
      prevCredits = snap.credits

      turnRecords.push({
        turn: idx + 1,
        prompt,
        exitCode: turnRes.exitCode,
        durationMs: turnRes.durationMs,
        assistantPreview: replyText.slice(0, 1200),
        turnToolsCalled: turnTools,
        turnCredits,
        cumulativeCreditsAtTurn: snap.credits,
        decisions: snap.exitCode === 3 ? snap.decisions : turnRes.exitCode === 3 ? snap.decisions : [],
        stderr: turnRes.stderr,
      })

      cumulativeCredits = Number((scenarioCreditsBefore + snap.credits).toFixed(6))
      console.log(
        `  [Turn ${idx + 1}] session=${sessionId} exit=${turnRes.exitCode} duration=${turnRes.durationMs}ms turnCredits=${turnCredits} sessionCredits=${snap.credits} (total=${cumulativeCredits})`,
      )
    }

    const finalExport =
      sessionId && !abortedScenario
        ? exportAndParseSession(sessionId, scenario.id)
        : {
            exportedPath: null,
            toolsCalled: [],
            toolResults: [],
            assistantMessages: [],
            decisions: [],
            credits: 0,
            models: [],
            routes: [],
          }

    const toolNames = finalExport.toolsCalled.map((t) => t.name)
    const { passed, assertions } = evaluateScenario(
      scenario,
      finalExport,
      turnRecords,
      abortedScenario,
    )

    report.scenarios.push({
      id: scenario.id,
      title: scenario.title,
      sessionId,
      passed,
      models: finalExport.models,
      routes: finalExport.routes,
      credits: finalExport.credits,
      estimatedRmb: Number((finalExport.credits * RMB_PER_CREDIT).toFixed(4)),
      toolsCalled: toolNames,
      toolErrorCount: finalExport.toolResults.filter((r) => r.isError).length,
      assertions,
      turns: turnRecords,
      exportPath: finalExport.exportedPath,
    })
  }
} finally {
  if (originalPrefsBackup !== null) {
    fs.writeFileSync(PREFS_PATH, originalPrefsBackup, 'utf8')
  }
}

if (existingReport && ONLY_SCENARIOS) {
  const byId = new Map(report.scenarios.map((s) => [s.id, s]))
  const merged = []
  for (const scenario of SCENARIOS) {
    if (byId.has(scenario.id)) {
      merged.push(byId.get(scenario.id))
      continue
    }
    const prev = existingReport.scenarios.find((s) => s.id === scenario.id)
    if (prev && prev.sessionId) {
      const reExport = exportAndParseSession(prev.sessionId, scenario.id)
      const { passed, assertions } = evaluateScenario(scenario, reExport, prev.turns ?? [], false)
      merged.push({ ...prev, passed, assertions })
    } else if (prev) {
      merged.push(prev)
    }
  }
  report.scenarios = merged
}

report.totalCredits = Number(
  report.scenarios.reduce((sum, s) => sum + (s.credits || 0), 0).toFixed(6),
)
report.totalEstimatedRmb = Number((report.totalCredits * RMB_PER_CREDIT).toFixed(4))
report.allPassed = report.scenarios.length === SCENARIOS.length && report.scenarios.every((s) => s.passed)

fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8')
console.log(`\nReport saved to ${REPORT_PATH}`)
console.log(
  JSON.stringify(
    {
      allPassed: report.allPassed,
      totalCredits: report.totalCredits,
      totalEstimatedRmb: report.totalEstimatedRmb,
      results: report.scenarios.map((s) => ({
        id: s.id,
        sessionId: s.sessionId,
        passed: s.passed,
        credits: s.credits,
        tools: s.toolsCalled,
        assertions: s.assertions,
      })),
    },
    null,
    2,
  ),
)
