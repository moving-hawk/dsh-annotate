// ============================== §5b official Markdown mounting ==============================
// The host ships exactly one Markdown renderer (KaTeX math, Shiki code blocks,
// the official CodeBlock chrome). The plugin never re-implements that pipeline:
// it mounts the official MarkdownText into plugin-owned containers, so a sent
// user bubble, a history entry and a hover note all show the same rendering as
// an assistant answer.
//
// The bundle's `require` is kept behind an alias: a bare `require("...")` call
// makes TypeScript treat this concatenated fragment as an ES module (NodeNext
// infers module-ness from the call), which would split it out of the shared
// script scope that the real bundle uses. The `typeof` guard also keeps the
// fragment loadable in the test harness, which evaluates the sources without a
// CommonJS `require` binding.
var hostRequire = typeof require === 'function' ? require : null;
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
    if (!hostRequire) throw new Error('module loader unavailable');
    var createRoot = hostRequire('react-dom/client').createRoot;
    var primitives = hostRequire('@deepseek-ai/dsh-client-ui-primitives');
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
  /**
   * `React.Component.call(this, props)` above assigns `this.props`; TS cannot
   * see through that call, so the instance shape is declared here.
   * @this {any}
   */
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

// A delimiter preceded by an odd backslash run is escaped, not a delimiter.
function escapedAt(text, index) {
  var count = 0;
  for (var i = index - 1; i >= 0 && text.charAt(i) === '\\'; i--) count += 1;
  return count % 2 === 1;
}

// Position of the next backtick run whose length is exactly `run`, or -1 when
// the opener has no closer on this line. CommonMark only closes a code span
// with a run of the same length, so a longer run is skipped as a whole.
function closingBacktickAt(line, from, run) {
  var i = from;
  while (i < line.length) {
    if (line.charAt(i) !== '`') {
      i += 1;
      continue;
    }
    var length = 1;
    while (line.charAt(i + length) === '`') length += 1;
    if (length === run) return i;
    i += length;
  }
  return -1;
}

// Unescaped `$$` delimiters outside inline code on one line. Both the hard-break
// state machine and `escapeHtmlAngles` need the same notion of "does this run
// of dollars really open/close display math", so they share one counter.
function mathDelimiterCount(line) {
  var count = 0, i = 0, codeRun = 0;
  while (i < line.length) {
    var ch = line.charAt(i);
    if (ch === '`') {
      var run = 1;
      while (line.charAt(i + run) === '`') run += 1;
      if (codeRun === 0) {
        if (closingBacktickAt(line, i + run, run) >= 0) codeRun = run;
      } else if (run === codeRun) {
        codeRun = 0;
      }
      i += run;
      continue;
    }
    if (codeRun === 0 && ch === '$' && line.charAt(i + 1) === '$' && !escapedAt(line, i)) {
      count += 1;
      i += 2;
      continue;
    }
    i += 1;
  }
  return count;
}

// The user message is plain text rendered with `omitHtml: true`, so a literal
// `<Tag>` in prose would be parsed as an HTML node and dropped. Escape only a
// `<` that can start a tag, and never inside inline code or `$...$` / `$$...$$`
// math (where `<` is literal content). Autolinks and angle-bracket link
// destinations are left alone: they are real Markdown and render as links.
function escapeHtmlAngles(line) {
  if (line.indexOf('<') < 0) return line;
  var out = '';
  var i = 0;
  var codeRun = 0;
  var mathEnd = 0;
  while (i < line.length) {
    var ch = line.charAt(i);
    if (codeRun === 0 && ch === '\\' && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '`') {
      var run = 1;
      while (line.charAt(i + run) === '`') run += 1;
      if (codeRun === 0) {
        // An unmatched backtick run is literal text; treating it as an open
        // code span would hide the rest of the line from `<Tag>` escaping.
        if (closingBacktickAt(line, i + run, run) >= 0) codeRun = run;
      } else if (run === codeRun) {
        codeRun = 0;
      }
      out += line.slice(i, i + run);
      i += run;
      continue;
    }
    if (codeRun === 0 && i >= mathEnd && ch === '$') {
      if (line.charAt(i + 1) === '$') {
        var dollarClose = line.indexOf('$$', i + 2);
        while (dollarClose >= 0 && escapedAt(line, dollarClose))
          dollarClose = line.indexOf('$$', dollarClose + 2);
        if (dollarClose >= 0) {
          mathEnd = dollarClose + 2;
          out += line.slice(i, mathEnd);
          i = mathEnd;
          continue;
        }
      } else {
        var close = line.indexOf('$', i + 1);
        if (close > i + 1) {
          mathEnd = close + 1;
          out += line.slice(i, close + 1);
          i = close + 1;
          continue;
        }
      }
    }
    if (codeRun === 0 && i >= mathEnd && ch === '<') {
      var rest = line.slice(i);
      var autolink = /^<[A-Za-z][A-Za-z0-9+.-]*:[^<>\s]*>/.test(rest) ||
          /^<[^<>\s@]+@[^<>\s]+>/.test(rest);
      if (!autolink && /^<[A-Za-z!?/]/.test(rest)) {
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

// ---------------------- legacy malformed fences ----------------------
// A sent message can contain a list marker and a fence on the same line: only
// the first line of a list-item code block follows the container prefix
// (`1. ```` ``` ````), and an external paste can look the same. CommonMark reads
// that as an empty fenced block inside the list item, leaks the code line into a
// paragraph, and then treats the later standalone closing ```` ``` ```` as a
// brand new unclosed fence that swallows the rest of the message into a code
// block.
//
// Repair only that malformed shape; a standalone fence line is never touched so
// a historical whole-code quote still renders as a code block. The marker keeps
// its own line and the fence/content/blank/closing lines are indented to the
// marker's content column (`1. ` -> 3 spaces, `- ` -> 2 spaces). The result is a
// normal "code block inside a list item", the code line stays verbatim and the
// following comment is a paragraph again.
// An info string is only accepted as a single language token (no spaces), so a
// prose line such as `1. ``` is the fence marker` is left alone.
var LEGACY_LIST_FENCE =
    /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+)(`{3,}|~{3,})([^\s]*)[ \t]*$/;

function fenceCloseIndex(lines, from, open) {
  var char = open.charAt(0);
  for (var i = from; i < lines.length; i++) {
    var match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]);
    if (match && match[1].charAt(0) === char && match[1].length >= open.length) return i;
  }
  return -1;
}

// A legal fence opener/close pair. Lines inside it are somebody's code sample,
// so the legacy repair must pass them through byte-for-byte.
var LEGAL_FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
var LEGAL_FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function isLegalFenceClose(line, open) {
  var match = LEGAL_FENCE_CLOSE.exec(line);
  return !!match && match[1].charAt(0) === open.charAt(0) &&
      match[1].length >= open.length;
}

function normalizeLegacyFences(text) {
  var source = String(text == null ? '' : text);
  if (source.indexOf('```') < 0 && source.indexOf('~~~') < 0) return source;
  var lines = source.split('\n');
  var out = [], changed = false, outerFence = null;
  for (var i = 0; i < lines.length; i++) {
    if (outerFence) {
      if (isLegalFenceClose(lines[i], outerFence)) outerFence = null;
      out.push(lines[i]);
      continue;
    }
    var legal = LEGAL_FENCE_OPEN.exec(lines[i]);
    if (legal) {
      outerFence = legal[1];
      out.push(lines[i]);
      continue;
    }
    var match = LEGACY_LIST_FENCE.exec(lines[i]);
    if (!match) {
      out.push(lines[i]);
      continue;
    }
    var indent = match[1], marker = match[2], fence = match[4];
    var info = String(match[5] || '');
    var pad = ' '.repeat(indent.length + marker.length + 1);
    out.push(indent + marker);
    changed = true;
    var close = fenceCloseIndex(lines, i + 1, fence);
    if (close < 0) {
      // No closing fence: only drop the malformed opener (it would otherwise
      // render an empty code block); the following lines stay exactly as
      // authored, so no unrelated prose can be swallowed.
      continue;
    }
    out.push(pad + fence + info);
    for (var k = i + 1; k < close; k++) out.push(pad + lines[k]);
    var closing = /^ {0,3}(`{3,}|~{3,})/.exec(lines[close]);
    out.push(pad + (closing ? closing[1] : fence));
    i = close;
  }
  return changed ? out.join('\n') : source;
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
  var text = normalizeLegacyFences(String(value == null ? '' : value).replace(/\r\n?/g, '\n'));
  if (!text) return '';
  var lines = text.split('\n');
  var out = [];
  var fence = null;
  var fenceIndent = 0;
  var math = false;
  var table = false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = trimLine(line);
    var next = lines[i + 1];
    if (fence) {
      // A fence opened inside a list item is closed at the same content column
      // (its own indent plus up to three spaces), not only at column 0-3.
      var close = new RegExp('^ {0,' + (fenceIndent + 3) + '}(`{3,}|~{3,})[ \\t]*$').exec(line);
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
    var open = /^( {0,3})(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[2];
      fenceIndent = open[1].length;
      out.push(line);
      continue;
    }
    // 4-space/tab indented code lines are literal too, and outrank a `$$` run
    // that is only the line's indented content.
    if (/^ {4,}|^\t/.test(line)) {
      out.push(line);
      continue;
    }
    if (trimmed.slice(0, 2) === '$$') {
      // `$$E=mc^2$$ 已知` closes on its own line: an even delimiter count means
      // no math block stays open. An odd count (or a bare `$$`) is deliberately
      // conservative: no later line gets a hard break.
      if (mathDelimiterCount(trimmed) % 2 === 1) {
        out.push(line);
        math = true;
        continue;
      }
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
