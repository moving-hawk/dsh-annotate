// dsh-annotate Node half.
//
// The feature itself lives in the browser bundle (lib/client.js). This side
// contributes one short, static system-prompt section so the model understands
// the annotation rows the user message may carry and knows how to point back at
// them. A reference is a quoted block followed by the user's comment; a
// single-line quote stays on the reference line, while a multi-line quote
// (display formula, code fence) follows it as a block:
//
//   !2-1! “quoted text”
//   the user's comment
//
//   !2-1! （历史批注：!1-1!）
//
//   $$
//   x^2
//   $$
//
//   the user's comment
//
// The client renders !2-1! in replies as a clickable tag. The text is static
// (no per-session variation), so it does not churn the prompt prefix cache.
//
// Display formulas in assistant replies get their own automatic clips
// (!F2-1!). A session projection folds them out of the session log so the
// dynamic system-prompt context can list the available clips without the
// model having to guess numbers.

export const name = 'dsh-annotate'

export const inject = ['systemPrompt']

const SECTION = [
  'The user can annotate passages of earlier replies. An annotation reference is written as !TURN-INDEX! (for example !2-1!). In a user message each reference is a quoted block followed by the user’s comment:',
  '',
  'A single-line quote stays on the reference line:',
  '',
  '!2-1! “verbatim quoted text”',
  'why is this needed?',
  '',
  'A quote that spans lines (a display formula, a code fence, or a multi-line passage) is placed as a block after the reference line:',
  '',
  '!2-1! （历史批注：!1-1!）',
  '',
  '$$',
  'x^2 + y^2 = z^2',
  '$$',
  '',
  'why is this needed?',
  '',
  'The user’s comment always begins on the line (or, after a multi-line quote, the paragraph) that follows the quoted text, and may itself span lines. A reference line may carry earlier revisions in the form （历史批注：!1-1!、!1-2!） — directly after the closing quote of a single-line quote, or after the !N-M! token when the quote is a block — and those tags point at earlier versions of the same passage; the parenthetical is absent when there are none. One message may carry several such blocks. The quoted text is verbatim from an earlier reply; the number identifies the annotation.',
  'When your reply addresses an annotation, you MUST cite it by writing its !N-M! token at the start of the sentence or paragraph that answers it. Cite every annotation you address, one by one, and never answer an annotated passage without citing its tag. Only cite ids that appear in the user\'s message; never invent ids. Do not wrap the token in brackets or markdown links.',
  '',
  'Formula clips: every display formula in an assistant reply automatically receives a formula clip id of the form !FTURN-INDEX! (for example !F2-1!).',
  'When a reply involves mathematical derivation, formula manipulation, a theorem proof, or quantitative analysis, write important equations as their own display formula ($$ ... $$) so they can be clipped. When you refer back to, substitute into, transform, combine, or compare a formula that appeared earlier, you MUST write its !Fn-m! token directly (for example: 将 !F2-1! 代入 !F1-2! 可得), instead of using an unanchored phrase such as “由上式” or “根据前文公式”.',
  'Only cite formula clips that appear in the available formula context or that the user actually wrote; never invent an id. Never wrap a !Fn-m! token in code formatting, brackets, or a Markdown link.'
].join('\n')

const FORMULA_PROJECTION_KEY = 'annotateFormulas'
const FORMULA_CONTEXT_NAME = 'dsh-annotate:formula-clips'
const FORMULA_CONTEXT_ORDER = 9050
const FORMULA_CONTEXT_WINDOW = 60
const FORMULA_CONTEXT_TEX_LIMIT = 140
const FORMULA_EXPLICIT_USER_MESSAGES = 5
const FORMULA_TEX_LIMIT = 4000
const FORMULA_LEAD_LIMIT = 360
const FORMULA_ID_RE = /^F[0-9]+-[0-9]+$/
const FORMULA_FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/

// ===================== formula clips: pure extraction =====================
// Keep this implementation byte-for-byte aligned with src/core.js; the client
// and the host MUST number the same reply identically.

/** @param {unknown} id @returns {boolean} */
function isFormulaId(id) {
  if (typeof id !== 'string' || !FORMULA_ID_RE.test(id)) return false
  const parts = id.slice(1).split('-')
  return parseInt(parts[0], 10) >= 1 && parseInt(parts[1], 10) >= 1
}

function maskInlineFormulaCode(line) {
  const text = String(line == null ? '' : line)
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text.charAt(i) !== '`') {
      out += text.charAt(i)
      i += 1
      continue
    }
    let run = 0
    while (text.charAt(i + run) === '`') run += 1
    const marker = new Array(run + 1).join('`')
    const close = text.indexOf(marker, i + run)
    if (close < 0) {
      out += text.slice(i)
      break
    }
    out += new Array(close + run - i + 1).join(' ')
    i = close + run
  }
  return out
}

function formulaEscapedAt(text, index) {
  let count = 0
  for (let i = index - 1; i >= 0 && text.charAt(i) === '\\'; i--) count += 1
  return count % 2 === 1
}

function formulaIndexOfUnescaped(text, needle, from) {
  let at = String(text).indexOf(needle, from)
  while (at >= 0) {
    if (!formulaEscapedAt(text, at)) return at
    at = String(text).indexOf(needle, at + needle.length)
  }
  return -1
}

function firstFormulaDelimiter(masked) {
  const dollar = formulaIndexOfUnescaped(masked, '$$', 0)
  const bracket = formulaIndexOfUnescaped(masked, '\\[', 0)
  if (dollar < 0 && bracket < 0) return null
  if (bracket < 0 || (dollar >= 0 && dollar < bracket)) return {token: '$$', index: dollar}
  return {token: '\\[', index: bracket}
}

function formulaLeadPrefix(line, index) {
  const prefix = String(line == null ? '' : line).slice(0, Math.max(0, index))
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' ')
  return formulaLeadSummary(prefix)
}

function truncateMathSafe(text, limit) {
  const str = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  if (!str) return ''
  const cap = Number(limit)
  if (!(cap > 0)) return ''
  if (str.length <= cap) return str
  let cut = Math.max(0, Math.floor(cap) - 1)
  const re = /\$[^$\n]+\$|\\\([^\n]+?\\\)/g
  let match
  while ((match = re.exec(str)) !== null) {
    if (match.index >= cut) break
    if (match.index < cut && cut < match.index + match[0].length) {
      cut = match.index
      break
    }
  }
  const prefix = str.slice(0, cut).trimEnd()
  return prefix ? prefix + '…' : ''
}

function formulaLeadSummary(line) {
  const math = []
  let text = String(line == null ? '' : line).replace(/\$[^$\n]+\$|\\\([^\n]+?\\\)/g, (segment) => {
    const index = math.length
    math.push(segment)
    return '\uE000M' + index + '\uE001'
  })
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/^\s*(?:>+\s*)+/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
    .replace(/[*_~]+/g, '')
    .replace(/`+/g, '')
    .replace(/\uE000M(\d+)\uE001/g, (_, idx) => math[Number(idx)] || '')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateMathSafe(text, FORMULA_LEAD_LIMIT)
}

/**
 * Extract the display formulas of one Markdown reply in document order.
 * Recognized forms: a ```math / ~~~math fence, `$$ ... $$` (single line or a
 * block) and `\[ ... \]`. Inline `$...$`, `\(...\)`, non-math code fences and
 * inline code spans never contribute.
 * @param {string} markdownText
 * @returns {{tex: string, lead: string}[]}
 */
function extractDisplayFormulas(markdownText) {
  const source = String(markdownText == null ? '' : markdownText).replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const formulas = []
  let lead = ''

  function rememberLead(line) {
    const summary = formulaLeadSummary(maskInlineFormulaCode(line))
    if (summary) lead = summary
  }
  function pushFormula(rawTex) {
    let tex = String(rawTex == null ? '' : rawTex).trim()
    if (!tex) return
    if (tex.length > FORMULA_TEX_LIMIT) tex = tex.slice(0, FORMULA_TEX_LIMIT)
    formulas.push({tex, lead})
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = FORMULA_FENCE_OPEN.exec(line)
    if (fence) {
      const marker = fence[1].charAt(0)
      const length = fence[1].length
      const info = fence[2].trim().toLowerCase()
      const closePattern = new RegExp(
        '^ {0,3}' + (marker === '`' ? '`' : '~') + '{' + length + ',}\\s*$')
      const body = []
      let j = i + 1
      while (j < lines.length && !closePattern.test(lines[j])) {
        body.push(lines[j])
        j += 1
      }
      if (info === 'math' || /^math\s/.test(info)) pushFormula(body.join('\n'))
      i = j + 1
      continue
    }
    const masked = maskInlineFormulaCode(line)
    let cursor = 0
    let blockConsumed = false
    let foundOnLine = false
    while (cursor < masked.length) {
      const next = firstFormulaDelimiter(masked.slice(cursor))
      if (!next) break
      const index = cursor + next.index
      const after = index + next.token.length
      const close = formulaIndexOfUnescaped(masked, next.token === '$$' ? '$$' : '\\]', after)
      if (close >= 0) {
        const prefix = formulaLeadPrefix(line, index)
        if (prefix) lead = prefix
        pushFormula(line.slice(after, close))
        foundOnLine = true
        cursor = close + next.token.length
        continue
      }
      const parts = [line.slice(after)]
      let end = i + 1
      let closedAt = -1
      const closer = next.token === '$$' ? '$$' : '\\]'
      while (end < lines.length) {
        const at = formulaIndexOfUnescaped(lines[end], closer, 0)
        if (at >= 0) {
          parts.push(lines[end].slice(0, at))
          closedAt = end
          break
        }
        parts.push(lines[end])
        end += 1
      }
      const prefixBlock = formulaLeadPrefix(line, index)
      if (prefixBlock) lead = prefixBlock
      if (closedAt >= 0) {
        pushFormula(parts.join('\n'))
        foundOnLine = true
        i = closedAt
      } else {
        i = lines.length - 1
      }
      blockConsumed = true
      break
    }
    if (!blockConsumed && !foundOnLine) rememberLead(line)
    i += 1
  }
  return formulas
}

// ===================== formula clips: projection fold =====================
function initFormulaState() {
  return {formulas: [], currentTurn: 0, turnSeq: -1, turnSeqs: {}}
}

function safeFormulaTurn(value) {
  const turn = Number(value)
  return Number.isSafeInteger(turn) && turn >= 1 ? turn : 0
}

function formulaEventSeq(event) {
  return Number.isSafeInteger(event && event.seq) ? event.seq : -1
}

/** @param {any} state @param {any} event @returns {any} */
function foldFormulaState(state, event) {
  if (!state || typeof state !== 'object' || !Array.isArray(state.formulas))
    state = initFormulaState()
  if (!event || typeof event.type !== 'string') return state
  if (event.type === 'turn/start') {
    const turn = safeFormulaTurn(event.data && event.data.turn)
    if (!turn) return state
    const seq = formulaEventSeq(event)
    const turnSeqs = Object.assign({}, state.turnSeqs || {})
    turnSeqs[String(turn)] = seq
    return {formulas: state.formulas, currentTurn: turn, turnSeq: seq, turnSeqs}
  }
  if (event.type !== 'assistant/message') return state
  const data = event.data || {}
  const turn = safeFormulaTurn(data.turn) || state.currentTurn
  if (!turn) return state
  const content = data.message && data.message.content
  if (!Array.isArray(content)) return state
  const extracted = []
  for (const block of content) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') continue
    for (const formula of extractDisplayFormulas(block.text)) extracted.push(formula)
  }
  // No display formula: the SAME state reference keeps the wire view untouched.
  if (!extracted.length) return state
  let nextIndex = 1
  for (const formula of state.formulas) {
    if (formula.turn === turn && formula.index >= nextIndex) nextIndex = formula.index + 1
  }
  const turnSeqs = state.turnSeqs || {}
  const seq = Number.isSafeInteger(turnSeqs[String(turn)]) && turnSeqs[String(turn)] >= 0
    ? turnSeqs[String(turn)]
    : (state.currentTurn === turn && state.turnSeq >= 0 ? state.turnSeq : formulaEventSeq(event))
  const additions = extracted.map((formula, offset) => ({
    id: 'F' + turn + '-' + (nextIndex + offset),
    turn,
    index: nextIndex + offset,
    seq,
    messageSeq: formulaEventSeq(event),
    tex: formula.tex,
    lead: formula.lead
  }))
  return {
    formulas: state.formulas.concat(additions),
    currentTurn: state.currentTurn,
    turnSeq: state.turnSeq,
    turnSeqs
  }
}

function foldFormulaEvents(events) {
  let state = initFormulaState()
  if (!Array.isArray(events)) return state
  for (const event of events) state = foldFormulaState(state, event)
  return state
}

function validateFormulaEntries(value) {
  if (!Array.isArray(value)) throw new Error('dsh-annotate: formula projection must be an array')
  for (const formula of value) {
    if (!formula || typeof formula !== 'object' || Array.isArray(formula))
      throw new Error('dsh-annotate: malformed formula entry')
    if (typeof formula.id !== 'string' || !FORMULA_ID_RE.test(formula.id))
      throw new Error('dsh-annotate: malformed formula id')
    if (!Number.isSafeInteger(formula.turn) || formula.turn < 1 ||
        !Number.isSafeInteger(formula.index) || formula.index < 1)
      throw new Error('dsh-annotate: malformed formula position')
    if (typeof formula.tex !== 'string' || typeof formula.lead !== 'string')
      throw new Error('dsh-annotate: malformed formula text')
  }
  return value
}

function parseFormulaState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('dsh-annotate: malformed formula projection state')
  validateFormulaEntries(value.formulas)
  if (value.turnSeqs != null && typeof value.turnSeqs !== 'object')
    throw new Error('dsh-annotate: malformed formula turn map')
  return value
}

const annotateFormulasProjection = {
  key: FORMULA_PROJECTION_KEY,
  stateVersion: 3,
  stateSchema: {parse: parseFormulaState},
  init: initFormulaState,
  apply: foldFormulaState,
  wire: {
    viewSchema: {parse: validateFormulaEntries},
    view: (state) => state.formulas,
    summary: false
  }
}

// =================== formula clips: dynamic context ===================
function sessionEvents(session) {
  try {
    const events = session && typeof session.snapshotEvents === 'function'
      ? session.snapshotEvents()
      : null
    return Array.isArray(events) ? events : []
  } catch (_) {
    return []
  }
}

function formulaStateOf(session, handle) {
  if (handle && typeof handle.stateOf === 'function') {
    try {
      const state = handle.stateOf(session)
      if (state && Array.isArray(state.formulas)) return state.formulas
    } catch (_) {
      // A cold/foreign session can miss the projection cell; fold the log.
    }
  }
  return foldFormulaEvents(sessionEvents(session)).formulas
}

// The user may cite an old formula that has slid out of the recent window;
// scan the last few user messages so those clips stay addressable.
function explicitUserFormulaIds(events) {
  const ids = []
  let seenMessages = 0
  for (let i = events.length - 1; i >= 0 && seenMessages < FORMULA_EXPLICIT_USER_MESSAGES; i--) {
    const event = events[i]
    if (!event || event.type !== 'user/message') continue
    seenMessages += 1
    const content = event.data && event.data.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!block || block.type !== 'text' || typeof block.text !== 'string') continue
      const re = /!F[0-9]+-[0-9]+!/g
      let match
      while ((match = re.exec(block.text)) !== null) {
        const id = match[0].slice(1, -1)
        if (ids.indexOf(id) < 0) ids.push(id)
      }
    }
  }
  return ids
}

function flattenFormulaTex(tex) {
  let text = String(tex == null ? '' : tex).replace(/\s+/g, ' ').trim()
  if (text.length > FORMULA_CONTEXT_TEX_LIMIT)
    text = text.slice(0, FORMULA_CONTEXT_TEX_LIMIT - 1) + '…'
  return text
}

function formulaContextText(assembleCtx, projection) {
  try {
    const session = assembleCtx &&
      (assembleCtx.agent && assembleCtx.agent.session || assembleCtx.session)
    if (!session) return ''
    const formulas = formulaStateOf(session, projection && projection.handle)
    // Zero formulas: no context at all, so a formula-free session pays no tokens.
    if (!formulas.length) return ''
    let selected = formulas
    if (formulas.length > FORMULA_CONTEXT_WINDOW) {
      const wanted = new Set()
      formulas.slice(-FORMULA_CONTEXT_WINDOW).forEach((formula) => wanted.add(formula.id))
      const known = new Set(formulas.map((formula) => formula.id))
      explicitUserFormulaIds(sessionEvents(session)).forEach((id) => {
        if (known.has(id)) wanted.add(id)
      })
      selected = formulas.filter((formula) => wanted.has(formula.id))
    }
    const lines = [
      'Available formula clips from earlier replies (cite verbatim as !Fn-m! when referencing):'
    ]
    for (const formula of selected) {
      lines.push('- !' + formula.id + '! (Turn ' + formula.turn + '): ' +
        flattenFormulaTex(formula.tex))
    }
    return lines.join('\n')
  } catch (_) {
    return ''
  }
}

// ===================== formula clips: registration =====================
function registerFormulaProjection(ctx, projection) {
  if (!ctx || typeof ctx.inject !== 'function') return
  let injected
  try {
    injected = ctx.inject(['sessionProjections'], async (scoped) => {
      const service = scoped && scoped.sessionProjections
      if (!service || typeof service.register !== 'function') return undefined
      try {
        const handle = await service.register(annotateFormulasProjection)
        if (!handle || typeof handle.stateOf !== 'function') return undefined
        projection.handle = handle
        return () => {
          if (projection.handle === handle) projection.handle = null
          try {
            Promise.resolve(handle.dispose()).catch(() => {})
          } catch (_) {
            // Teardown must never throw through the plugin disposer.
          }
        }
      } catch (_) {
        // A host without the projection service keeps the DOM-only clips.
        return undefined
      }
    })
  } catch (_) {
    return
  }
  if (injected && typeof injected.catch === 'function') injected.catch(() => {})
}

export function apply(ctx) {
  const projection = {handle: null}
  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    ctx.effect(() =>
      ctx.systemPrompt.section({
        name: 'dsh-annotate:annotation-reference',
        order: 9000,
        interpolate: false,
        text: SECTION
      })
    )
  }
  if (ctx.systemPrompt && typeof ctx.systemPrompt.context === 'function') {
    ctx.effect(() =>
      ctx.systemPrompt.context({
        name: FORMULA_CONTEXT_NAME,
        order: FORMULA_CONTEXT_ORDER,
        interpolate: false,
        text: (assembleCtx) => formulaContextText(assembleCtx, projection)
      })
    )
  }
  registerFormulaProjection(ctx, projection)
}

export const __internals = {
  SECTION,
  FORMULA_LEAD_LIMIT,
  truncateMathSafe,
  extractDisplayFormulas,
  isFormulaId,
  annotateFormulasProjection,
  initFormulaState,
  foldFormulaState,
  foldFormulaEvents,
  formulaContextText,
  validateFormulaEntries,
  explicitUserFormulaIds
}

export default {name, inject, apply}
