import { createElement, type ReactNode } from 'react'

export type QuoteToken =
  | { type: 'text'; value: string }
  | { type: 'sup'; value: string }
  | { type: 'tab' }

const QUOTE_TOKEN_PATTERN = /(\t)|\^\{(\S(?:[^{}\t\r\n]*\S)?)\}/g

export function parseQuoteTokens(text: string): QuoteToken[] {
  const tokens: QuoteToken[] = []
  let cursor = 0
  QUOTE_TOKEN_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = QUOTE_TOKEN_PATTERN.exec(text)) !== null) {
    if (match.index > cursor) tokens.push({ type: 'text', value: text.slice(cursor, match.index) })
    tokens.push(match[1] === '\t' ? { type: 'tab' } : { type: 'sup', value: match[2] })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) tokens.push({ type: 'text', value: text.slice(cursor) })
  return tokens
}

export function renderQuoteText(text: string): ReactNode {
  const tokens = parseQuoteTokens(text)
  if (tokens.every(token => token.type === 'text')) return text
  return tokens.map((token, index) => {
    if (token.type === 'tab') return createElement('span', { key: index, className: 'mcal-quote-tab' }, '\t')
    if (token.type === 'sup') return createElement('sup', { key: index }, token.value)
    return token.value
  })
}
