// ============================== §5b official Markdown mounting ==============================
// The host ships exactly one Markdown renderer (KaTeX math, Shiki code blocks,
// the official CodeBlock chrome). The plugin never re-implements that pipeline:
// it mounts the official MarkdownText into plugin-owned containers, so a sent
// user bubble, a history entry and a hover note all show the same rendering as
// an assistant answer.
var RICH_LABELS = {code: {copyLabel: '复制', copiedLabel: '已复制'}, footnotes: '脚注'};
// container -> {root}; a container gets exactly one React root for its lifetime.
var markdownRoots = new Map();
var markdownWarned = false;
var markdownRendererCache = null;
var markdownRendererCached = false;

function warnMarkdownOnce(message, error) {
  if (markdownWarned) return;
  markdownWarned = true;
  if (window.console && window.console.warn)
    window.console.warn('dsh-annotate: ' + message, error);
}

// Resolve the official renderer once (success and failure are both cached: a
// minimal/fixture host has no primitives module, and every row of every tick
// must not retry the require). A missing renderer degrades to plain text and
// never breaks the annotation layer itself.
function markdownRenderer() {
  if (markdownRendererCached) return markdownRendererCache;
  markdownRendererCached = true;
  try {
    if (typeof React === 'undefined' || !React || !h) throw new Error('react unavailable');
    var createRoot = require('react-dom/client').createRoot;
    var primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    var MarkdownText = primitives && primitives.MarkdownText;
    if (typeof createRoot !== 'function' || !MarkdownText)
      throw new Error('official Markdown renderer unavailable');
    markdownRendererCache = {createRoot: createRoot, MarkdownText: MarkdownText};
  } catch (error) {
    markdownRendererCache = null;
    warnMarkdownOnce('official Markdown renderer unavailable; falling back to plain text', error);
  }
  return markdownRendererCache;
}

// A MarkdownText render error is thrown while React commits the tree, so a
// try/catch around root.render() cannot see it. The boundary keeps one broken
// message from surfacing as an uncaught render error in the host console and
// falls back to the original plain text (shown with its own line breaks).
function createRichBoundary() {
  function RichBoundary(props) {
    React.Component.call(this, props);
    this.state = {failed: false};
  }
  RichBoundary.prototype = Object.create(React.Component.prototype);
  RichBoundary.prototype.constructor = RichBoundary;
  RichBoundary.getDerivedStateFromError = function() {
    return {failed: true};
  };
  RichBoundary.prototype.render = function() {
    if (this.state && this.state.failed) {
      return h(
          'div', {className: 'dshAnnoRichFallback'},
          String(this.props.fallbackText == null ? '' : this.props.fallbackText));
    }
    return this.props.children == null ? null : this.props.children;
  };
  return RichBoundary;
}
var RichBoundary = null;
function richBoundary() {
  if (RichBoundary) return RichBoundary;
  if (typeof React === 'undefined' || !React || !React.Component || !h) return null;
  RichBoundary = createRichBoundary();
  return RichBoundary;
}

// One official Markdown subtree. `omitHtml` keeps raw HTML out of user text;
// KaTeX/Shiki and their CSS stay the host's own implementation.
function richElement(text, variant, renderer) {
  var modules = renderer || markdownRenderer();
  if (!modules) return null;
  var value = String(text == null ? '' : text);
  var content = h(modules.MarkdownText, {
    text: value,
    streaming: false,
    labels: RICH_LABELS,
    variant: variant === 'compact' ? 'compact' : 'body',
    omitHtml: true
  });
  var boundary = richBoundary();
  return boundary ? h(boundary, {fallbackText: value}, content) : content;
}

// Mount (or update) official Markdown inside `container`. A container keeps one
// React root: a second createRoot() on the same node would warn, so later calls
// only re-render. Returns false when the renderer is unavailable or the root
// cannot be created; callers then show plain text instead.
function markdownMount(container, text, options) {
  if (!container || container.nodeType !== 1) return false;
  var renderer = markdownRenderer();
  if (!renderer) return false;
  var element = richElement(text, options && options.variant, renderer);
  if (!element) return false;
  var entry = markdownRoots.get(container);
  try {
    if (!entry) {
      entry = {root: renderer.createRoot(container)};
      markdownRoots.set(container, entry);
    }
    entry.root.render(element);
    return true;
  } catch (error) {
    warnMarkdownOnce('Markdown mount failed; falling back to plain text', error);
    markdownUnmount(container);
    return false;
  }
}

function markdownUnmount(container) {
  if (!container) return;
  var entry = markdownRoots.get(container);
  if (!entry) return;
  markdownRoots.delete(container);
  try {
    // The host may already have removed the container (virtualisation, session
    // switch); React still needs the unmount call, but its errors are ours.
    entry.root.unmount();
  } catch (_) {
  }
}

function disposeMarkdownRoots() {
  var containers = Array.from(markdownRoots.keys());
  for (var i = 0; i < containers.length; i++) markdownUnmount(containers[i]);
  markdownRoots.clear();
}

// Sidebar/hover rendering is React-owned, so it uses a plain component instead
// of a manually managed root. Rendering is an enhancement: when the official
// renderer is missing the raw text is still returned, so a history entry never
// disappears just because Markdown is unavailable.
function RichMarkdown(props) {
  var text = String(props && props.text == null ? '' : props.text);
  var element = richElement(text, props && props.variant);
  if (element) return element;
  return h ? h('span', {className: 'dshAnnoRichFallback'}, text) : null;
}

function trimLine(value) {
  return String(value == null ? '' : value).replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
}

// GFM delimiter row (`|---|:--:|` and the no-outer-pipe variants). A table row
// must keep its bytes: a hard-break's trailing spaces would otherwise land on
// the last cell of every row.
function isTableDelimiter(value) {
  var text = trimLine(value);
  if (text.indexOf('|') < 0) return false;
  return /^\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?$/.test(text);
}

// The user message is plain text rendered with `omitHtml: true`, so a literal
// `<Tag>` in prose would be parsed as an HTML node and dropped. Escape only a
// `<` that can start a tag, and never inside inline code or `$...$` math (where
// `<` is literal content). Autolinks and angle-bracket link destinations are
// left alone: they are real Markdown and render as links.
function escapeHtmlAngles(line) {
  if (line.indexOf('<') < 0) return line;
  var out = '';
  var i = 0;
  var codeFence = 0;
  var mathEnd = 0;
  while (i < line.length) {
    var ch = line.charAt(i);
    if (codeFence === 0 && ch === '\\' && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '`') {
      var run = 1;
      while (line.charAt(i + run) === '`') run += 1;
      if (codeFence === 0) codeFence = run;
      else if (run === codeFence) codeFence = 0;
      out += line.slice(i, i + run);
      i += run;
      continue;
    }
    if (codeFence === 0 && i >= mathEnd && ch === '$' && line.charAt(i + 1) !== '$') {
      var close = line.indexOf('$', i + 1);
      if (close > i + 1) {
        mathEnd = close + 1;
        out += line.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    if (codeFence === 0 && i >= mathEnd && ch === '<') {
      var rest = line.slice(i);
      var autolink = /^<[A-Za-z][A-Za-z0-9+.-]*:[^<>\s]*>/.test(rest) ||
          /^<[^<>\s@]+@[^<>\s]+>/.test(rest);
      if (!autolink && /^<[A-Za-z!?\/]/.test(rest)) {
        out += '\\<';
        i += 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

// Convert the plain text of a sent user message into Markdown that keeps the
// line breaks the author typed. The official renderer emits a soft line break
// as a plain "\n" text node, which collapses under `white-space: normal`; two
// trailing spaces make it a hard break. Fenced code, `$$` math, indented code
// and GFM tables keep their bytes untouched, and a `<Tag>`-looking run in prose
// is escaped so `omitHtml: true` cannot silently drop the user's text.
//
// A `$$` block that never closes (for example `$$ x $$ trailing`) is treated as
// an open math block for the rest of the message, so no later line gets a hard
// break. That is deliberately conservative: a stray hard break inside math is
// worse than a lost one in prose.
function markdownKeepBreaks(value) {
  var text = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
  if (!text) return '';
  var lines = text.split('\n');
  var out = [];
  var fence = null;
  var math = false;
  var table = false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = trimLine(line);
    var next = lines[i + 1];
    if (fence) {
      var close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1].charAt(0) === fence.charAt(0) && close[1].length >= fence.length)
        fence = null;
      out.push(line);
      continue;
    }
    if (math) {
      out.push(line);
      if (trimmed.length >= 2 && trimmed.slice(-2) === '$$') math = false;
      continue;
    }
    var open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1];
      out.push(line);
      continue;
    }
    if (trimmed.slice(0, 2) === '$$') {
      out.push(line);
      if (!(trimmed.length >= 4 && trimmed.slice(-2) === '$$')) math = true;
      continue;
    }
    // 4-space/tab indented code lines are literal too.
    if (/^ {4,}|^\t/.test(line)) {
      out.push(line);
      continue;
    }
    if (table) {
      if (trimmed && line.indexOf('|') >= 0) {
        out.push(escapeHtmlAngles(line));
        continue;
      }
      table = false;
    }
    if (!table && trimmed && next !== undefined && line.indexOf('|') >= 0 &&
        isTableDelimiter(next)) {
      table = true;
      out.push(escapeHtmlAngles(line));
      continue;
    }
    if (!trimmed) {
      out.push(line);
      continue;
    }
    var escaped = escapeHtmlAngles(line);
    out.push(next !== undefined && trimLine(next) !== '' && !/[ ]{2,}$/.test(line) ?
                escaped + '  ' :
                escaped);
  }
  return out.join('\n');
}

// Whether a sidebar/hover text is worth rendering as Markdown. Kept cheap and
// deliberately conservative: plain prose stays a plain text node, so existing
// innerText contracts (and truncation) are unchanged.
function looksLikeMarkdown(value) {
  var text = String(value == null ? '' : value);
  if (!text) return false;
  if (text.indexOf('$') >= 0) return true;
  if (text.indexOf('`') >= 0) return true;
  if (text.indexOf('**') >= 0 || text.indexOf('__') >= 0 || text.indexOf('~~') >= 0) return true;
  if (/(^|\n)[ \t]{0,3}#{1,6}/.test(text)) return true;
  if (/(^|\n)[ \t]*[-*+] /.test(text)) return true;
  if (/(^|\n)[ \t]*\d+[.)] /.test(text)) return true;
  if (/(^|\n)[ \t]*>/.test(text)) return true;
  if (/(^|\n)[ \t]*\|/.test(text)) return true;
  if (/\[[^\]\n]*\]\([^)\n]*\)/.test(text)) return true;
  return false;
}
