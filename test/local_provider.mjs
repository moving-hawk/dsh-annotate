// Deterministic local LLM adapter for the isolated audit host.
//
// The real `dsh web` composition loads this module through a --patch overlay.
// It registers one provider route and answers every call from local code:
// no network, no credentials, no external model.  The reply is deliberately
// rich (prose paragraphs, inline/display math, fenced code, list, quote) so the
// annotation GUI has stable material to select.
//
// The module imports the installed, read-only dsh-llm package by absolute path
// because the audit profile has no node_modules of its own.

const DEFAULT_DSH_LLM = '/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh-llm/lib/index.js'

export const name = 'audit-local-provider'
export const inject = ['llm']

const REPLY = `## 合成回复：本地确定性 provider

这一段是隔离宿主中的固定合成文本，用于验证选择、标注、追问与笔记，不调用任何外部模型。第一段故意写长一些，方便在段落中间、结尾以及跨行位置做拖选，观察工具条出现的位置和遮挡情况。

第二段包含行内公式 $x^2 + y^2 = z^2$ 与普通文字。下面是独立公式块：

$$
\\int_0^1 x^2\\,dx = \\frac{1}{3}
$$

代码块也保持固定：

\`\`\`javascript
function square(x) {
  const b = 2;
  return x * x + b;
}
\`\`\`

- 列表一：用于检查列表项中的选择
- 列表二：用于检查连续标注

> 引用行：**粗体引用** 与普通文本。

最后一段是收尾文字，方便在回复末尾做第二次拖选，并确认新的标注不会吞掉前文。`

const TITLE = '合成会话标题'

function isTitleRequest(options) {
  const system = typeof options.system === 'string' ? options.system : ''
  return /concise title for an AI coding-assistant session/i.test(system)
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
