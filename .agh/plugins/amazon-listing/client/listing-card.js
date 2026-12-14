import React from 'react'
import { workbenchNavigation } from '@agnes/web-client'

const DRAFT_RE = /ecom\/drafts\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\/|$)/

function draftIdFromText(text) {
  const match = String(text || '').match(DRAFT_RE)
  return match?.[1] || ''
}

function draftIdFromValue(value, depth = 0) {
  if (!value || depth > 4) return ''
  if (typeof value === 'string') {
    const direct = draftIdFromText(value)
    if (direct) return direct
    try {
      return draftIdFromValue(JSON.parse(value), depth + 1)
    } catch {
      return ''
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = draftIdFromValue(item, depth + 1)
      if (found) return found
    }
    return ''
  }
  if (typeof value === 'object') {
    if (typeof value.draftId === 'string' && value.draftId.trim()) return value.draftId.trim()
    for (const key of ['text', 'path', 'argsPreview', 'resultPreview', 'content', 'structured', 'result']) {
      const found = draftIdFromValue(value[key], depth + 1)
      if (found) return found
    }
  }
  return ''
}

function draftIdFromTurn(data) {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : []
  for (const node of nodes) {
    const found = draftIdFromValue(node)
    if (found) return found
  }
  return draftIdFromValue(data?.turn)
}

function ListingOpenCard({ draftId }) {
  return React.createElement(
    'button',
    {
      type: 'button',
      'data-testid': 'listing-open-card',
      'data-draft-id': draftId,
      onClick: () => {
        try {
          sessionStorage.setItem('listing:pending-draft', draftId)
        } catch {
          /* the panel also reads the event */
        }
        window.dispatchEvent(new CustomEvent('listing:open-draft', { detail: { draftId } }))
        workbenchNavigation.open('application.product-view', { draftId, ts: Date.now() })
      },
      style: {
        display: 'flex',
        width: 'min(440px, 100%)',
        textAlign: 'left',
        gap: 12,
        marginTop: 8,
        padding: '12px 14px',
        borderRadius: 12,
        border: '1px solid var(--agnes-border-subtle, rgba(0,0,0,0.12))',
        background: 'var(--agnes-surface-raised, #fff)',
        color: 'inherit',
        cursor: 'pointer',
      },
    },
    React.createElement('span', { 'aria-hidden': true, style: { fontSize: 20, lineHeight: '24px' } }, '▤'),
    React.createElement(
      'span',
      { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } },
      React.createElement('strong', null, 'Listing'),
      React.createElement('span', { style: { fontSize: 13, opacity: 0.72 } }, `${draftId} · 打开商品视图`),
    ),
  )
}

export function registerListingTurnCard(ctx) {
  return ctx.conversationCards?.register?.({
    id: 'listing-open-card',
    order: 40,
    matches(card) {
      return card.kind === 'conversation.turn-tail' && Boolean(draftIdFromTurn(card.data))
    },
    component({ card }) {
      const draftId = draftIdFromTurn(card.data)
      return draftId ? React.createElement(ListingOpenCard, { draftId }) : null
    },
  })
}
