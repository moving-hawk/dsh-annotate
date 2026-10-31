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
  'When your reply addresses an annotation, you MUST cite it by writing its !N-M! token at the start of the sentence or paragraph that answers it. Cite every annotation you address, one by one, and never answer an annotated passage without citing its tag. Only cite ids that appear in the user\'s message; never invent ids. Do not wrap the token in brackets or markdown links.'
].join('\n')

export function apply(ctx) {
  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: 'dsh-annotate:annotation-reference',
      order: 9000,
      interpolate: false,
      text: SECTION
    })
  )
}

export default { name, inject, apply }
