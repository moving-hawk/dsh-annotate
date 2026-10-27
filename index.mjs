// dsh-annotate Node half.
//
// The feature itself lives in the browser bundle (lib/client.js). This side
// contributes one short, static system-prompt section so the model understands
// the annotation rows the user message may carry and knows how to point back at
// them:
//
//   !2-1! “quoted text” — comment
//
// The client renders !2-1! in replies as a clickable tag. The text is static
// (no per-session variation), so it does not churn the prompt prefix cache.

export const name = 'dsh-annotate'

export const inject = ['systemPrompt']

const SECTION = [
  'The user can annotate passages of earlier replies. An annotation reference is written as !TURN-INDEX! (for example !2-1!) and is expanded in a user message as:',
  '',
  '!2-1! “verbatim quoted text” — the user’s comment',
  '',
  'The quoted text is verbatim from an earlier reply; the number identifies the annotation. A row may also list earlier revisions, e.g. （历史批注：!1-1!）; those tags point at earlier versions of the same passage.',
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
