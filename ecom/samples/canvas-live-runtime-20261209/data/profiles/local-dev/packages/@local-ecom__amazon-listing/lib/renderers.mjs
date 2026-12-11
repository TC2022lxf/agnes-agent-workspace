function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function safeImageSrc(rawPath, draftId) {
  if (!rawPath || typeof rawPath !== 'string') return ''
  const trimmed = rawPath.trim()
  if (/^(javascript|data:text\/html|vbscript):/i.test(trimmed)) return ''
  if (draftId) {
    const draftPrefix = `ecom/drafts/${draftId}/`
    const samplePrefix = `ecom/samples/${draftId}/`
    if (trimmed.startsWith(draftPrefix)) return trimmed.slice(draftPrefix.length)
    if (trimmed.startsWith(samplePrefix)) return trimmed.slice(samplePrefix.length)
  }
  return trimmed
}

function stripTags(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function auditBadgeText(draft, complianceReport) {
  const state = complianceReport?.auditState ?? draft?.auditState ?? 'unchecked'
  const blockers = complianceReport?.blockingCount ?? draft?.blockingCount ?? 0
  if (state === 'passed' && blockers === 0) return 'COMPLIANT (PASSED)'
  if (state === 'blocked' || blockers > 0) return `BLOCKED (${blockers} blocker${blockers === 1 ? '' : 's'})`
  return 'UNCHECKED (Audit Pending)'
}

/**
 * Strictly ordered Amazon US Product Detail Page Markdown deliverable.
 */
export function renderAmazonMarkdown(draft, metrics, complianceReport = null) {
  const lines = []
  const statusLabel = auditBadgeText(draft, complianceReport)
  const asinLabel = draft.asin ? draft.asin : 'NEW / BLANK ASIN'
  const specs = draft.technicalSpecs && typeof draft.technicalSpecs === 'object' ? draft.technicalSpecs : {}
  const provenance = draft.fieldSources && typeof draft.fieldSources === 'object' ? draft.fieldSources : {}
  const images = Array.isArray(draft.images) ? draft.images : []
  const bullets = Array.isArray(draft.bullets) ? draft.bullets : []
  const history = Array.isArray(draft.revisionHistory) ? draft.revisionHistory : []

  lines.push(`# Amazon US Listing Preview — ${asinLabel}`)
  lines.push('')
  lines.push(
    `- **Draft ID**: \`${draft.draftId}\` | **Revision**: \`rev ${draft.revision}\` | **Auto-Fix Round**: \`${draft.autoFixRound ?? 0}/2\``,
  )
  lines.push(
    `- **Marketplace**: \`${draft.market ?? 'US'}\` | **Origin**: \`${draft.origin ?? 'new_from_zero'}\` | **Status**: **${statusLabel}**`,
  )
  lines.push(`- **Category Breadcrumb**: ${draft.categoryBreadcrumb || 'Uncategorized'}`)
  lines.push('')

  lines.push('## 1. Product Title')
  lines.push('')
  lines.push(`> ${draft.title || '(empty)'}`)
  lines.push('')
  if (draft.highlights) {
    lines.push('### Product Highlights (SOP Split)')
    lines.push('')
    lines.push(`> ${draft.highlights}`)
    lines.push('')
    lines.push(
      `- **Title Length**: \`${metrics.titleChars} chars\` | **Highlights**: \`${metrics.highlightsChars ?? draft.highlights.length} chars\` | **Combined**: \`${metrics.combinedTitleChars ?? metrics.titleChars} / ${metrics.titleMaxChars} chars\` (${metrics.titleOverLimit ? 'OVER LIMIT' : 'within limit'})`,
    )
  } else {
    lines.push(
      `- **Length**: \`${metrics.titleChars} / ${metrics.titleMaxChars} chars\` (${metrics.titleOverLimit ? 'OVER LIMIT' : 'within limit'})`,
    )
  }
  lines.push('')

  lines.push('## 2. Brand, Offer & Reference Context')
  lines.push('')
  lines.push(`- **Brand**: ${draft.brand || 'Generic / Unbranded'}`)
  lines.push(`- **Target Price**: ${draft.price || 'TBD'}`)
  lines.push(
    `- **Reference ASINs**: ${Array.isArray(draft.referenceAsins) && draft.referenceAsins.length ? draft.referenceAsins.join(', ') : 'None'}`,
  )
  lines.push('')

  lines.push('## 3. Product Images & Media Gallery (Ordered Slots)')
  lines.push('')
  if (images.length === 0) {
    lines.push('_No image slots defined yet._')
  } else {
    for (let i = 0; i < images.length; i += 1) {
      const img = images[i]
      const slot = img.slot ?? i + 1
      const role = img.role ?? (slot === 1 ? 'main' : 'secondary')
      const status = img.status ?? 'planned'
      lines.push(`### Slot ${slot} (${role.toUpperCase()}) — Status: \`${status}\``)
      if (img.path) lines.push(`- **File**: \`${img.path}\``)
      if (img.artifactUri) lines.push(`- **Artifact**: \`${img.artifactUri}\``)
      if (img.alt) lines.push(`- **Alt / Title**: ${img.alt}`)
      if (img.prompt) lines.push(`- **Generation Prompt**: ${img.prompt}`)
      if (img.requirements) lines.push(`- **Compliance Spec**: ${img.requirements}`)
      lines.push('')
    }
  }

  lines.push('## 4. About This Item (Bullet Points 1–5)')
  lines.push('')
  if (bullets.length === 0) {
    lines.push('_No bullet points defined._')
  } else {
    bullets.forEach((bullet, idx) => {
      lines.push(`${idx + 1}. ${bullet} _(${String(bullet).length} chars)_`)
    })
  }
  lines.push('')

  lines.push('## 5. Product Description')
  lines.push('')
  lines.push(draft.description || '_(empty)_')
  lines.push('')
  lines.push(`- **Length**: \`${metrics.descriptionChars} / ${metrics.descriptionMaxChars} chars\``)
  lines.push('')

  lines.push('## 6. Product Information (Technical Details)')
  lines.push('')
  const specEntries = Object.entries(specs)
  if (specEntries.length === 0) {
    lines.push('_No technical specifications provided._')
  } else {
    lines.push('| Attribute | Value |')
    lines.push('| --- | --- |')
    for (const [k, v] of specEntries) {
      lines.push(`| ${String(k).replace(/\|/g, '\\|')} | ${String(v).replace(/\|/g, '\\|')} |`)
    }
  }
  lines.push('')

  lines.push('## 7. Backend Search Terms (Seller Central)')
  lines.push('')
  lines.push('```text')
  lines.push(draft.searchTerms || '')
  lines.push('```')
  lines.push(
    `- **UTF-8 Size**: \`${metrics.searchTermsBytesUtf8} / ${metrics.searchTermsMaxBytesUtf8} bytes\` (${metrics.searchTermsOverBytes ? 'OVER LIMIT' : 'within limit'})`,
  )
  lines.push('')

  lines.push('## 8. Field Provenance (`user` / `scraped` / `inferred`)')
  lines.push('')
  const provEntries = Object.entries(provenance)
  if (provEntries.length === 0) {
    lines.push('- _No provenance map recorded._')
  } else {
    for (const [field, src] of provEntries) {
      lines.push(`- \`${field}\`: \`${src}\``)
    }
  }
  lines.push('')

  lines.push('## 9. Revision Change Log')
  lines.push('')
  if (history.length === 0) {
    lines.push('- `rev 1`: Initial structured draft saved.')
  } else {
    for (const entry of history) {
      lines.push(
        `- \`rev ${entry.revision}\` (${entry.mode ?? 'save'} · ${entry.timestamp ?? ''}): ${entry.summary ?? ''}`,
      )
      if (Array.isArray(entry.changes)) {
        for (const ch of entry.changes) {
          lines.push(
            `  - \`${ch.target}\`: \`${String(ch.before ?? '').slice(0, 80)}\` → \`${String(ch.after ?? '').slice(0, 80)}\` (${ch.reason ?? ''})`,
          )
        }
      }
    }
  }
  lines.push('')

  lines.push('## 10. Compliance Audit Summary')
  lines.push('')
  if (!complianceReport) {
    lines.push('- _No compliance report attached yet. Run `amazon-compliance` tools before delivery._')
  } else {
    lines.push(`- **Can Deliver As Compliant**: \`${Boolean(complianceReport.canDeliverAsCompliant)}\``)
    lines.push(
      `- **Blockers**: \`${complianceReport.blockingCount ?? 0}\` | **Warnings**: \`${complianceReport.warningCount ?? 0}\``,
    )
    if (complianceReport.tierSummary) {
      const ts = complianceReport.tierSummary
      lines.push(
        `- **官方规则 (Official)**: \`${ts.official?.blockingCount ?? 0} blocker / ${ts.official?.warningCount ?? 0} warn\` | **个人偏好 (Personal)**: \`${ts.personal?.blockingCount ?? 0} blocker / ${ts.personal?.warningCount ?? 0} warn\` | **任务契约 (Task Brief)**: \`${ts.taskBrief?.blockingCount ?? 0} blocker / ${ts.taskBrief?.warningCount ?? 0} warn\``,
      )
    }
    if (complianceReport.nextRequiredAction) {
      lines.push(`- **Next Required Action**: \`${complianceReport.nextRequiredAction}\``)
    }
    const findings = Array.isArray(complianceReport.findings) ? complianceReport.findings : []
    if (findings.length === 0) {
      lines.push('- No policy, similarity, IP, or image violations detected.')
    } else {
      for (const f of findings) {
        lines.push(
          `- **[${String(f.severity).toUpperCase()}]** \`${f.target}\` (${f.ruleId ?? f.category}): ${f.message}`,
        )
      }
    }
    if (Array.isArray(complianceReport.escalationChoices) && complianceReport.escalationChoices.length > 0) {
      lines.push('')
      lines.push('### Escalation Choices for User Decision')
      complianceReport.escalationChoices.forEach((choice, idx) => {
        lines.push(`${idx + 1}. **${choice.title}**: ${choice.description}`)
      })
    }
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * Self-contained Amazon US Product Detail Page (PDP) HTML preview.
 * Zero external network/CDN dependencies; all dynamic strings are HTML-escaped.
 */
export function renderAmazonHtmlPreview(draft, metrics, complianceReport = null) {
  const asinLabel = draft.asin ? draft.asin : 'NEW-BLANK-ASIN'
  const statusText = auditBadgeText(draft, complianceReport)
  const isBlocked =
    complianceReport?.auditState === 'blocked' ||
    (complianceReport?.blockingCount ?? draft?.blockingCount ?? 0) > 0
  const isPassed =
    (complianceReport?.auditState ?? draft?.auditState) === 'passed' &&
    (complianceReport?.blockingCount ?? draft?.blockingCount ?? 0) === 0
  const statusClass = isPassed ? 'badge-pass' : isBlocked ? 'badge-block' : 'badge-warn'

  const images = Array.isArray(draft.images) ? draft.images : []
  const mainImage = images.find((img) => img.role === 'main' || img.slot === 1) ?? images[0] ?? null
  const bullets = Array.isArray(draft.bullets) ? draft.bullets : []
  const specs = draft.technicalSpecs && typeof draft.technicalSpecs === 'object' ? draft.technicalSpecs : {}
  const history = Array.isArray(draft.revisionHistory) ? draft.revisionHistory : []
  const findings = Array.isArray(complianceReport?.findings) ? complianceReport.findings : []
  const escalationChoices = Array.isArray(complianceReport?.escalationChoices)
    ? complianceReport.escalationChoices
    : []

  const mainImageHtml = (() => {
    if (!mainImage) {
      return `<div class="planned-stage"><div class="planned-tag">NO IMAGE SLOT</div><p>No main image plan provided yet.</p></div>`
    }
    const src = safeImageSrc(mainImage.path, draft.draftId)
    if ((mainImage.status === 'generated' || mainImage.status === 'uploaded') && src) {
      return `<img class="main-img" src="${escapeHtml(src)}" alt="${escapeHtml(mainImage.alt || draft.title)}" />`
    }
    return `
      <div class="planned-stage">
        <div class="planned-tag">PLANNED MAIN IMAGE · PURE WHITE #FFFFFF</div>
        <div class="planned-title">${escapeHtml(mainImage.alt || 'Main Product Studio Shot')}</div>
        <div class="planned-prompt">${escapeHtml(mainImage.prompt || 'Pure white background product photograph, >=1600x1600px, no badges or text overlay.')}</div>
        <div class="planned-spec">${escapeHtml(mainImage.requirements || 'Aspect ~1:1 · Longest side >=1000px · Pure White RGB >=245')}</div>
      </div>
    `
  })()

  const thumbsHtml = images
    .map((img, idx) => {
      const slot = img.slot ?? idx + 1
      const role = img.role ?? (slot === 1 ? 'main' : 'secondary')
      const roleLabel = role === 'a_plus' ? 'A+' : role
      return `<div class="thumb-item ${idx === 0 ? 'active' : ''}">
        <span class="thumb-slot">#${escapeHtml(slot)}</span>
        <span class="thumb-role">${escapeHtml(roleLabel)}</span>
        <span class="thumb-status">${escapeHtml(img.status ?? 'planned')}</span>
      </div>`
    })
    .join('')

  const bulletsHtml = bullets
    .map(
      (b, idx) => `<li>
        <span class="bullet-text">${escapeHtml(b)}</span>
        <span class="char-pill">${escapeHtml(String(b).length)} chars</span>
      </li>`,
    )
    .join('')

  const specsHtml = Object.entries(specs)
    .map(
      ([k, v]) => `<tr>
        <th>${escapeHtml(k)}</th>
        <td>${escapeHtml(v)}</td>
      </tr>`,
    )
    .join('')

  const findingsHtml =
    findings.length === 0
      ? `<div class="audit-ok">No compliance blockers or warnings recorded.</div>`
      : findings
        .map(
          (f) => `<div class="finding finding-${escapeHtml(f.severity)}">
          <div class="finding-head">
            <span class="finding-sev">${escapeHtml(String(f.severity).toUpperCase())}</span>
            <code class="finding-target">${escapeHtml(f.target)}</code>
            <span class="finding-rule">${escapeHtml(f.ruleId ?? f.category)}</span>
          </div>
          <div class="finding-msg">${escapeHtml(f.message)}</div>
          ${f.evidence ? `<div class="finding-ev">Evidence: ${escapeHtml(f.evidence)}</div>` : ''}
        </div>`,
        )
        .join('')

  const historyHtml = history
    .map((entry) => {
      const diffRows = Array.isArray(entry.changes)
        ? entry.changes
          .map(
            (c) => `<tr>
            <td><code>${escapeHtml(c.target)}</code></td>
            <td class="diff-before">${escapeHtml(c.before ?? '')}</td>
            <td class="diff-after">${escapeHtml(c.after ?? '')}</td>
            <td>${escapeHtml(c.reason ?? '')}</td>
          </tr>`,
          )
          .join('')
        : ''
      return `<div class="rev-item">
        <div class="rev-head"><strong>rev ${escapeHtml(entry.revision)}</strong> · ${escapeHtml(entry.mode ?? 'save')} · ${escapeHtml(entry.summary ?? '')}</div>
        ${diffRows ? `<div class="table-wrap"><table class="diff-table"><thead><tr><th>Field</th><th>Before</th><th>After</th><th>Reason</th></tr></thead><tbody>${diffRows}</tbody></table></div>` : ''}
      </div>`
    })
    .join('')

  const escalationHtml =
    escalationChoices.length > 0
      ? `<div class="escalation-box">
          <h3>User Decision Required (Max Auto-Fix Rounds Reached)</h3>
          <ol>${escalationChoices.map((c) => `<li><strong>${escapeHtml(c.title)}:</strong> ${escapeHtml(c.description)}</li>`).join('')}</ol>
        </div>`
      : ''

  const searchPct = Math.min(
    100,
    Math.round((metrics.searchTermsBytesUtf8 / Math.max(1, metrics.searchTermsMaxBytesUtf8)) * 100),
  )

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" href="data:," />
<title>Amazon US Preview — ${escapeHtml(asinLabel)} (${escapeHtml(draft.draftId)})</title>
<style>
  :root {
    --amz-navy: #131921;
    --amz-subnav: #232f3e;
    --amz-orange: #ff9900;
    --amz-yellow: #ffd814;
    --amz-amber: #ffa41c;
    --amz-teal: #007185;
    --amz-price: #b12704;
    --amz-ok: #067d62;
    --amz-border: #d5d9d9;
    --amz-bg: #ffffff;
    --amz-soft: #f7fafa;
    --amz-text: #0f1111;
    --amz-muted: #565959;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: var(--amz-text); background: var(--amz-bg); line-height: 1.45; overflow-x: hidden; }
  code { overflow-wrap: anywhere; word-break: break-word; }
  .topbar { background: var(--amz-navy); color: #fff; padding: 10px 20px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
  .brand-logo { font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
  .brand-logo span { color: var(--amz-orange); }
  .preview-meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12px; }
  .pill { padding: 3px 10px; border-radius: 999px; font-weight: 600; background: #2c3847; color: #fff; }
  .badge-pass { background: #067d62; }
  .badge-block { background: #b12704; }
  .badge-warn { background: #8f5400; }
  .subnav { background: var(--amz-subnav); color: #e6e6e6; padding: 7px 20px; font-size: 12px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  .page { max-width: 1320px; margin: 0 auto; padding: 16px 20px 48px; }
  .breadcrumb { font-size: 12px; color: var(--amz-muted); margin-bottom: 16px; overflow-wrap: anywhere; }
  .hero { display: grid; grid-template-columns: 80px minmax(280px, 420px) minmax(300px, 1fr) 290px; gap: 20px; align-items: start; }
  .hero > * { min-width: 0; }
  @media (max-width: 1024px) { .hero { grid-template-columns: 1fr; } }
  .thumb-rail { display: flex; flex-direction: column; gap: 8px; }
  @media (max-width: 1024px) { .thumb-rail { flex-direction: row; overflow-x: auto; } }
  .thumb-item { border: 1px solid var(--amz-border); border-radius: 6px; padding: 6px; font-size: 11px; display: flex; flex-direction: column; gap: 2px; background: #fff; min-width: 72px; }
  .thumb-item.active { border: 2px solid #e77600; box-shadow: 0 0 3px 2px rgba(228,121,17,.25); }
  .thumb-slot { font-weight: 700; }
  .thumb-status { color: var(--amz-teal); text-transform: uppercase; font-size: 10px; }
  .stage-box { border: 1px solid #eaeded; border-radius: 8px; background: #fff; min-height: 360px; display: flex; align-items: center; justify-content: center; padding: 16px; }
  .main-img { max-width: 100%; max-height: 400px; object-fit: contain; }
  .planned-stage { width: 100%; min-height: 320px; border: 2px dashed #aab7b8; border-radius: 8px; background: #fff; padding: 20px; display: flex; flex-direction: column; justify-content: center; gap: 10px; }
  .planned-tag { display: inline-block; align-self: flex-start; font-size: 11px; font-weight: 700; color: #067d62; background: #e6f4f1; padding: 3px 8px; border-radius: 4px; }
  .planned-title { font-weight: 700; font-size: 15px; }
  .planned-prompt { font-size: 13px; color: #232f3e; background: var(--amz-soft); padding: 10px; border-radius: 6px; border: 1px solid #e7e7e7; }
  .planned-spec { font-size: 12px; color: var(--amz-muted); }
  .pdp-title { font-size: 22px; font-weight: 500; margin: 0 0 6px; color: var(--amz-text); overflow-wrap: anywhere; }
  .store-link { font-size: 13px; color: var(--amz-teal); margin-bottom: 6px; display: inline-block; }
  .rating-row { font-size: 13px; color: var(--amz-muted); padding-bottom: 10px; border-bottom: 1px solid #e7e7e7; margin-bottom: 10px; display: flex; gap: 12px; flex-wrap: wrap; }
  .stars { color: #9c4f00; font-weight: 700; }
  .price-row { font-size: 24px; font-weight: 600; color: var(--amz-price); margin: 8px 0 12px; }
  .metric-chip { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 4px; background: #f0f2f2; color: #0f1111; margin-left: 6px; font-weight: 500; }
  .metric-over { background: #fbe9e7; color: #b12704; font-weight: 700; }
  .section-h { font-size: 16px; font-weight: 700; margin: 14px 0 8px; }
  .bullets { margin: 0; padding-left: 18px; }
  .bullets li { margin-bottom: 8px; font-size: 14px; overflow-wrap: anywhere; }
  .char-pill { font-size: 11px; color: var(--amz-muted); background: #f0f2f2; padding: 1px 6px; border-radius: 4px; margin-left: 4px; }
  .buybox { border: 1px solid var(--amz-border); border-radius: 8px; padding: 16px; background: #fff; }
  .buybox .price-row { margin-top: 0; }
  .stock { color: var(--amz-ok); font-size: 16px; font-weight: 600; margin: 8px 0; }
  .btn-mock { width: 100%; border: none; border-radius: 999px; padding: 9px 12px; font-size: 13px; font-weight: 600; margin-top: 8px; cursor: default; color: #0f1111; }
  .btn-cart { background: var(--amz-yellow); }
  .btn-buy { background: var(--amz-amber); }
  .buybox-meta { margin-top: 12px; font-size: 12px; color: var(--amz-muted); border-top: 1px solid #eaeded; padding-top: 10px; overflow-wrap: anywhere; }
  .lower-section { margin-top: 28px; padding-top: 20px; border-top: 1px solid #e7e7e7; }
  .desc-box { background: #fff; font-size: 14px; padding: 12px 16px; border: 1px solid #eaeded; border-radius: 8px; overflow-wrap: anywhere; }
  .table-wrap { width: 100%; max-width: 100%; overflow-x: auto; }
  .spec-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .spec-table th, .spec-table td { border: 1px solid #e7e7e7; padding: 8px 12px; text-align: left; overflow-wrap: anywhere; }
  .spec-table th { width: 35%; max-width: 240px; background: #f3f3f3; font-weight: 600; color: #333; }
  .search-box { background: var(--amz-soft); border: 1px solid var(--amz-border); border-radius: 8px; padding: 12px 16px; overflow-wrap: anywhere; }
  .meter { height: 8px; background: #e7e7e7; border-radius: 4px; overflow: hidden; margin: 8px 0; }
  .meter-fill { height: 100%; background: ${metrics.searchTermsOverBytes ? '#b12704' : '#067d62'}; width: ${searchPct}%; }
  .finding { border-left: 4px solid #888; padding: 10px 12px; margin-bottom: 10px; background: #fafafa; border-radius: 4px; overflow-wrap: anywhere; }
  .finding-blocker { border-left-color: #b12704; background: #fff5f5; }
  .finding-warning { border-left-color: #8f5400; background: #fffaf2; }
  .finding-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12px; margin-bottom: 4px; }
  .finding-sev { font-weight: 700; }
  .finding-target { background: #eee; padding: 1px 6px; border-radius: 3px; }
  .audit-ok { padding: 12px; background: #e6f4f1; color: #067d62; border-radius: 6px; font-weight: 600; }
  .rev-item { border: 1px solid #e7e7e7; border-radius: 6px; padding: 10px 12px; margin-bottom: 10px; overflow-wrap: anywhere; }
  .diff-table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; }
  .diff-table th, .diff-table td { border: 1px solid #e7e7e7; padding: 6px 8px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  .diff-table th:first-child, .diff-table td:first-child { white-space: nowrap; width: 1%; min-width: 110px; overflow-wrap: normal; word-break: normal; }
  .diff-table td:first-child code { overflow-wrap: normal; word-break: normal; }
  .diff-before { background: #fff5f5; }
  .diff-after { background: #f0faf6; }
  .escalation-box { margin-top: 14px; border: 2px solid #b12704; background: #fff5f5; border-radius: 8px; padding: 14px; }
</style>
</head>
<body>
  <header class="topbar">
    <div class="brand-logo">amazon<span>.com</span> <small style="font-weight:400;opacity:.85">US PDP Preview</small></div>
    <div class="preview-meta">
      <span class="pill">ASIN: ${escapeHtml(asinLabel)}</span>
      <span class="pill">Draft: ${escapeHtml(draft.draftId)}</span>
      <span class="pill">rev ${escapeHtml(draft.revision)} · auto-fix ${escapeHtml(draft.autoFixRound ?? 0)}/2</span>
      <span class="pill ${statusClass}">${escapeHtml(statusText)}</span>
    </div>
  </header>
  <div class="subnav" role="region" aria-label="Marketplace metadata">
    <div>Marketplace: <strong>United States (en-US)</strong> · Origin: <strong>${escapeHtml(draft.origin ?? 'new_from_zero')}</strong></div>
    <div>Image Mode: <strong>${escapeHtml(metrics.generatedImageCount > 0 ? 'Generated / Uploaded' : 'Conservative Planned Prompts')}</strong></div>
  </div>
  <main class="page">
    <div class="breadcrumb">${escapeHtml(draft.categoryBreadcrumb || 'Sports & Outdoors > Camping & Hiking')}</div>
    <section class="hero">
      <aside class="thumb-rail" aria-label="Gallery slots">${thumbsHtml}</aside>
      <div class="stage-box">${mainImageHtml}</div>
      <div>
        <h1 class="pdp-title">${escapeHtml(draft.highlights ? `${draft.title || ''} ${draft.highlights}`.trim() : draft.title || '(empty title)')}
          <span class="metric-chip ${metrics.titleOverLimit ? 'metric-over' : ''}">${escapeHtml(metrics.combinedTitleChars ?? metrics.titleChars)} / ${escapeHtml(metrics.titleMaxChars)} chars</span>
        </h1>
        <span class="store-link">Brand: ${escapeHtml(draft.brand || 'Generic / Unbranded')}</span>
        <div class="rating-row">
          <span class="stars">★★★★☆ Preview</span>
          <span>Target Marketplace: Amazon.com (US)</span>
        </div>
        <div class="price-row">${escapeHtml(draft.price || '$0.00')}</div>
        <div class="section-h">About this item</div>
        <ul class="bullets">${bulletsHtml}</ul>
      </div>
      <aside class="buybox" aria-label="Buy Box preview">
        <div class="price-row">${escapeHtml(draft.price || '$0.00')}</div>
        <div class="stock">Draft Readiness Preview</div>
        <div style="font-size:12px;color:#565959;">Blockers: <strong>${escapeHtml(complianceReport?.blockingCount ?? draft?.blockingCount ?? 0)}</strong> · Warnings: <strong>${escapeHtml(complianceReport?.warningCount ?? 0)}</strong></div>
        <button type="button" class="btn-mock btn-cart">Add to Cart (Preview)</button>
        <button type="button" class="btn-mock btn-buy">Publish Candidate (Requires Confirmation)</button>
        <div class="buybox-meta">
          <div>Draft ID: <code>${escapeHtml(draft.draftId)}</code></div>
          <div>Revision: <code>rev ${escapeHtml(draft.revision)}</code></div>
          <div>Reference ASINs: ${escapeHtml((draft.referenceAsins ?? []).join(', ') || 'None')}</div>
        </div>
      </aside>
    </section>

    <section class="lower-section">
      <h2 class="section-h">Product Description <span class="metric-chip">${escapeHtml(metrics.descriptionChars)} / ${escapeHtml(metrics.descriptionMaxChars)} chars</span></h2>
      <div class="desc-box">${escapeHtml(stripTags(draft.description || ''))}</div>
    </section>

    <section class="lower-section">
      <h2 class="section-h">Product Information</h2>
      <div class="table-wrap"><table class="spec-table"><tbody>${specsHtml || '<tr><th>Specs</th><td>None</td></tr>'}</tbody></table></div>
    </section>

    <section class="lower-section">
      <h2 class="section-h">Backend Search Terms (Seller Central) <span class="metric-chip ${metrics.searchTermsOverBytes ? 'metric-over' : ''}">${escapeHtml(metrics.searchTermsBytesUtf8)} / ${escapeHtml(metrics.searchTermsMaxBytesUtf8)} UTF-8 bytes</span></h2>
      <div class="search-box">
        <div class="meter"><div class="meter-fill"></div></div>
        <code>${escapeHtml(draft.searchTerms || '')}</code>
      </div>
    </section>

    <section class="lower-section">
      <h2 class="section-h">Compliance Audit & Revision History</h2>
      ${findingsHtml}
      ${escalationHtml}
      <div style="margin-top:16px;">${historyHtml || '<div class="rev-item">rev 1: Initial draft</div>'}</div>
    </section>
  </main>
</body>
</html>
`
}
