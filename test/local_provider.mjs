// Deterministic local LLM adapter for the isolated real-host audit.
//
// The real `dsh web` composition loads this module through a --patch overlay.
// It registers one provider route and answers every call from local code:
// no network, no credentials, no external model. The reply carries the exact
// display-math cases used by the copy audit (plain formula, integral/fraction,
// aligned table, \tag equation number, cases). Auxiliary session-title calls
// use the installed `purpose: 'session-title'` signal and receive a short title
// instead of the full math reply.
//
// The module imports the installed, read-only dsh-llm package by absolute path
// because the isolated runtime has no node_modules of its own.

const DEFAULT_DSH_LLM = '/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh-llm/lib/index.js'

export const name = 'audit-local-provider'
export const inject = ['llm']

const REPLY = `## 合成回复：本地确定性 provider

这一段是隔离真实宿主中的固定合成文本，用于验证选择、标注与复制，不调用任何外部模型。它包含行内代码 \`const answer = 42\` 与行内公式 $x^2 + y^2 = z^2$，方便检查普通文本投影没有被公式逻辑影响。

$$
a^2+b^2=c^2
$$

$$
\\int_0^1 x^2\\,dx=\\frac{a+b}{c+d}
$$

$$
\\begin{aligned}
a^2+b^2&=c^2 \\\\
x+y&=z
\\end{aligned}
$$

$$
\\mathbb{R}+x^2=y^2\\tag{1}
$$

$$
\\begin{cases}
x^2 & x>0 \\\\
-x & x\\le 0
\\end{cases}
$$

- 列表项一：普通文本选择
- 列表项二：与公式相邻的文本

> 引用行：**粗体引用** 与普通文本。

最后一段是收尾文字，方便在回复末尾做第二次拖选，并确认新的标注不会吞掉前文。`

const TITLE = '合成数学会话'

function messageText(message) {
  const content = message && message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(part => part && (part.type === 'text' || part.type === 'reasoning'))
    .map(part => part.text || '')
    .join('\n')
}

function isTitleRequest(options) {
  // 0.2.2-rc.2 exposes the purpose instead of a dedicated `system` field for
  // loop-built calls; older compositions also passed the instruction as
  // `options.system`, so both are accepted.
  if (options.purpose === 'session-title') return true
  if (typeof options.system === 'string' &&
      /concise title for an AI coding-assistant session/i.test(options.system)) return true
  return Array.isArray(options.messages) && options.messages.some(
    message => message && message.role === 'system' &&
      /concise title for an AI coding-assistant session/i.test(messageText(message))
  )
}

function replyFor(options) {
  if (isTitleRequest(options)) return TITLE
  const turns = Array.isArray(options.messages) ? options.messages.length : 0
  return `${REPLY}\n\n<!-- local-provider turn=${turns} model=${options.model} -->`
}

export async function apply(ctx, config = {}) {
  const { LlmAdapter } = await import(process.env.AUDIT_DSH_LLM_ENTRY || DEFAULT_DSH_LLM)
  const provider = String(config.provider || 'audit-local')
  const model = String(config.model || 'audit-local')

  class LocalAdapter extends LlmAdapter {
    providerInfo(id) {
      return { id, name: 'Audit local deterministic' }
    }

    async listModels(id) {
      return [{ provider: id, id: model, name: 'Audit local', inputModalities: ['text'] }]
    }

    async resolveModel(id, requested) {
      return {
        provider: id,
        id: requested,
        name: 'Audit local',
        inputModalities: ['text'],
        context: { contextWindow: 200000 },
        defaultMaxTokens: 4096,
      }
    }

    async *stream(options) {
      const text = replyFor(options)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      const step = 120
      for (let offset = 0; offset < text.length; offset += step) {
        if (options.signal?.aborted) {
          yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted' } } }
          return
        }
        yield { type: 'text-delta', index: 0, text: text.slice(offset, offset + step) }
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 64, outputTokens: Math.ceil(text.length / 4) } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  // The registration is owned by the plugin fiber: disposal removes the route
  // when the composition unloads or reloads.
  ctx.effect(() => ctx.llm.registerAdapter([provider], new LocalAdapter()))
}
