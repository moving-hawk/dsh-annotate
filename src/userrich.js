// ============================== §5c sent user bubble rendering ==============================
// The host renders a sent user message as plain text through the
// `conversation.user.text` factory, and a factory slot cannot be replaced by a
// plugin ("already has a definition"). The plugin therefore keeps the host
// bubble (hidden) as the authoritative plain text - detectSent() and the
// reference lookups still read it - and inserts a sibling container that renders
// the raw snapshot text as Markdown. Everything is re-checked from the 900ms
// tick, so a host re-render heals within one tick.
//
// A message may carry question references (`!4-1! “quote”` + the user's comment
// after it, see core.js annotationRowText()). Those are rendered as quote
// blocks: one `div.dshAnnoQuoteBlock` per located row, weak-coloured origin and
// normal-coloured comment, wrapped by a left border. A message without a
// located row keeps the original single-root rendering path untouched.
var userRichStates = new Map();
var userRichWarned = false;

function warnUserRichOnce(message, error) {
  if (userRichWarned) return;
  userRichWarned = true;
  if (window.console && window.console.warn)
    window.console.warn('dsh-annotate: ' + message, error);
}

// `data-chat-node-key` is only unique inside one session; several session DOM
// trees can be mounted at once (tabs, split view), so the state key is scoped by
// the conversation root that owns the row.
function userRichSessionKey(row, nodeKey, fallbackSessionId) {
  var holder = row && row.closest ? row.closest('[data-conversation-session]') : null;
  var sessionId = holder ? holder.getAttribute('data-conversation-session') : '';
  return String(sessionId || fallbackSessionId || '') + '|' + String(nodeKey || '');
}

function userRichBubble(row) {
  return row ? row.querySelector('[data-message-bubble]:not([data-dsh-anno-rich])') : null;
}

function userRichContainerOf(row) {
  return row ? row.querySelector('[data-dsh-anno-rich]') : null;
}

// Keep the host bubble (and its reference chips / extraBlock toggles) whenever
// it owns native controls; hiding it for Markdown would drop their interaction.
function userRichHasNativeContent(bubble) {
  return !!(bubble && bubble.querySelector &&
      bubble.querySelector('button, [role="button"], [data-ref-chip]'));
}

// Locate one question row inside the raw sent text. The canonical
// annotationRowText() match is tried first (it is the single source of truth for
// the row shape), then the same row without its trailing newlines (the host
// trims message-edge whitespace, so a final row loses it), then the tolerant
// locateLooseRow() fallback anchored at this token position. Returns null when
// the row cannot be placed, so the token stays literal text.
function userRichLocateRow(text, item, at) {
  var row = annotationRowText(item);
  if (row && text.slice(at, at + row.length) === row) {
    var exact = row.replace(/\n+$/, '');
    return {exact: true, origin: exact, commentStart: at + row.length, rowEnd: at + exact.length};
  }
  var trimmed = row ? annotationRowExact(item) : '';
  if (trimmed && text.slice(at, at + trimmed.length) === trimmed) {
    return {
      exact: true,
      origin: trimmed,
      commentStart: at + trimmed.length,
      rowEnd: at + trimmed.length
    };
  }
  var loose = locateLooseRow(text.slice(at), item);
  if (loose < 0) return null;
  return {
    exact: false,
    origin: String(row || '').replace(/\n+$/, ''),
    commentStart: at + loose,
    rowEnd: at + loose
  };
}

// Split one sent message into plain Markdown text and question-quote blocks.
// `itemFor(id)` is the store lookup (it may be empty while the session store is
// still loading): a token without a locatable question stays literal text, so a
// quote block appears as soon as the store arrives and the signature changes.
//
// The comment uses the same semantics as the sidebar: everything after the row
// up to a Markdown hard break, the next `!n-m!` token or EOF (commentAfter).
function planUserRich(raw, itemFor) {
  var text = String(raw == null ? '' : raw);
  if (!text) return {segments: [{kind: 'text', text: ''}], signature: 'empty', quoted: false};
  var segments = [];
  // `cursor` is the output boundary, `scan` only the regex position: an
  // unresolved token must stay literal and must not advance `cursor`.
  var cursor = 0;
  var scan = 0;
  var quoted = false;
  var pattern = /!(\d+-\d+)!/g;
  while (scan <= text.length) {
    pattern.lastIndex = scan;
    var match = pattern.exec(text);
    if (!match) break;
    var at = match.index;
    var item;
    try {
      item = itemFor ? itemFor(match[1]) : null;
    } catch (_) {
      item = null;
    }
    if (!item || !isQuestion(item)) {
      scan = at + match[0].length;
      continue;
    }
    var located = userRichLocateRow(text, item, at);
    if (!located) {
      scan = at + match[0].length;
      continue;
    }
    var comment = commentAfter(text, located.commentStart);
    var blockEnd = located.rowEnd;
    if (comment) {
      var first = text.slice(located.commentStart).search(/\S/);
      if (first >= 0) blockEnd = located.commentStart + first + comment.length;
    }
    if (blockEnd <= at) {
      scan = at + match[0].length;
      continue;
    }
    if (at > cursor) {
      var before = text.slice(cursor, at);
      if (before) segments.push({kind: 'text', text: before});
    }
    segments.push({kind: 'quote', id: item.id, origin: located.origin, comment: comment});
    quoted = true;
    cursor = blockEnd;
    scan = Math.max(scan, blockEnd);
  }
  if (!quoted)
    return {segments: [{kind: 'text', text: text}], signature: 'plain', quoted: false};
  if (cursor < text.length) segments.push({kind: 'text', text: text.slice(cursor)});
  var signature = 'quote:' + segments
      .map(function(segment) {
        if (segment.kind === 'text') return 't' + textDigest(segment.text);
        return 'q' + segment.id + '/' + textDigest(segment.origin) + '/' +
            textDigest(segment.comment);
      })
      .join('|');
  return {segments: segments, signature: signature, quoted: true};
}

function disposeUserRichChildren(children) {
  if (!children) return;
  for (var i = 0; i < children.length; i++) {
    try {
      markdownUnmount(children[i]);
    } catch (_) {
    }
  }
}

function userRichChild(parent, className, attribute) {
  var node = document.createElement('div');
  node.className = className;
  if (attribute) node.setAttribute(attribute, '');
  parent.appendChild(node);
  return node;
}

// Multi-root body for a message that contains quote blocks: every text part,
// origin and comment owns its own MarkdownText root. Returns the child
// containers (for teardown) or null when a mount failed; the caller then
// degrades the whole message to plain text.
function mountUserRichSegments(container, segments) {
  var children = [];
  function fail() {
    disposeUserRichChildren(children);
    while (container.firstChild) container.removeChild(container.firstChild);
    return null;
  }
  for (var i = 0; i < segments.length; i++) {
    var segment = segments[i];
    if (segment.kind === 'text') {
      if (!String(segment.text || '').trim()) continue;
      var part = userRichChild(container, 'dshAnnoRichPart', 'data-dsh-anno-rich-part');
      if (!markdownMount(part, markdownKeepBreaks(segment.text))) return fail();
      children.push(part);
      continue;
    }
    var block = document.createElement('div');
    block.className = 'dshAnnoQuoteBlock';
    block.setAttribute('data-dsh-anno-quote', String(segment.id || ''));
    var origin = userRichChild(block, 'dshAnnoQuoteOrigin', 'data-dsh-anno-quote-origin');
    if (!markdownMount(origin, markdownKeepBreaks(segment.origin))) return fail();
    children.push(origin);
    if (segment.comment) {
      var note = userRichChild(block, 'dshAnnoQuoteNote', 'data-dsh-anno-quote-note');
      if (!markdownMount(note, markdownKeepBreaks(segment.comment))) return fail();
      children.push(note);
    }
    container.appendChild(block);
  }
  return children;
}

// Insert the Markdown container after the host bubble and hide the bubble. On a
// missing renderer the container still gets the raw text (white-space:pre-wrap),
// so the visible message never disappears.
function renderUserRich(row, bubble, key, nodeKey, raw, plan) {
  if (!row || !bubble || !bubble.parentNode) return false;
  if (userRichHasNativeContent(bubble)) return false;
  teardownUserRich(key);
  var container = document.createElement('div');
  var className = String(bubble.className || '').replace(/\s+/g, ' ').trim();
  container.className = 'dshAnnoRich' + (className ? ' ' + className : '');
  container.setAttribute('data-dsh-annotate', '');
  container.setAttribute('data-dsh-anno-rich', '');
  container.setAttribute('data-dsh-anno-rich-for', String(nodeKey || ''));
  container.setAttribute('data-text-interaction-source', '');
  var hiddenStyle = bubble.getAttribute('style');
  var children = null;
  var mounted;
  try {
    if (plan && plan.quoted) {
      children = mountUserRichSegments(container, plan.segments);
      mounted = children !== null;
    } else {
      mounted = markdownMount(container, markdownKeepBreaks(raw));
    }
  } catch (error) {
    warnUserRichOnce('user bubble Markdown mount failed', error);
    mounted = false;
  }
  if (!mounted) {
    // Degrade the whole message at once - the renderer is shared, so a partial
    // multi-root body would be worse than plain text (and `nomarkdown=1` must
    // keep textContent === raw).
    disposeUserRichChildren(children);
    children = null;
    while (container.firstChild) container.removeChild(container.firstChild);
    container.classList.add('dshAnnoRichFallback');
    container.textContent = String(raw || '');
    warnUserRichOnce('user bubble fell back to plain text', new Error('Markdown renderer unavailable'));
  }
  bubble.parentNode.insertBefore(container, bubble.nextSibling);
  bubble.style.display = 'none';
  bubble.setAttribute('data-dsh-anno-rich-hidden', '');
  row.setAttribute('data-dsh-anno-rich-row', String(nodeKey || ''));
  userRichStates.set(key, {
    row: row,
    bubble: bubble,
    container: container,
    text: String(raw || ''),
    hiddenStyle: hiddenStyle,
    nodeKey: String(nodeKey || ''),
    children: mounted && children ? children : [],
    signature: plan ? plan.signature : 'plain'
  });
  return true;
}

function teardownUserRich(key) {
  var state = userRichStates.get(key);
  if (!state) return false;
  userRichStates.delete(key);
  disposeUserRichChildren(state.children);
  try {
    markdownUnmount(state.container);
  } catch (_) {
  }
  if (state.container && state.container.parentNode)
    state.container.parentNode.removeChild(state.container);
  var bubble = state.bubble;
  if (bubble) {
    // Restore the exact attribute the host wrote; a re-rendered replacement
    // bubble is simply left alone (it is already visible).
    if (state.hiddenStyle === null || state.hiddenStyle === undefined)
      bubble.removeAttribute('style');
    else
      bubble.setAttribute('style', state.hiddenStyle);
    bubble.removeAttribute('data-dsh-anno-rich-hidden');
  }
  if (state.row) state.row.removeAttribute('data-dsh-anno-rich-row');
  return true;
}

function teardownAllUserRich() {
  var keys = Array.from(userRichStates.keys());
  for (var i = 0; i < keys.length; i++) teardownUserRich(keys[i]);
  userRichStates.clear();
}

// One pass over the rendered user rows. `textForRow(nodeKey)` returns the raw
// message text from the chat snapshot (never the DOM: the plugin's own `!n-m!`
// spans make the DOM irreversible); `itemFor(id)` is the store lookup used to
// decide which tokens are question rows. The caller resolves the snapshot once
// and closes over it instead of querying per row.
// `scopeRoot` restricts the pass to rows owned by that conversation root (the
// host adapter's main occurrence); an embedded occurrence can render the same
// Session, so ids alone cannot separate its rows. Omitting the argument keeps
// the diagnostic whole-document sweep.
function userRichRowInScope(row, scopeRoot, expectedSessionId) {
  if (!scopeRoot) return false;
  // The root must still advertise the Session whose snapshot the caller read:
  // React commits a switch before the rebind, and rows of the next Session must
  // be neither read nor passed back through `textForRow`.
  if (scopeRoot.getAttribute('data-conversation-session') !== expectedSessionId) return false;
  var holder = row && row.closest ? row.closest('[data-conversation-session]') : null;
  return holder === scopeRoot;
}

function syncUserRichRows(textForRow, fallbackSessionId, itemFor, scopeRoot) {
  var rows = document.querySelectorAll(USER_ROW_SELECTOR);
  var scoped = scopeRoot !== undefined;
  var seen = new Set();
  var rendered = 0;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (scoped && !userRichRowInScope(row, scopeRoot, fallbackSessionId)) continue;
    var nodeKey = row.getAttribute('data-chat-node-key');
    if (!nodeKey) continue;
    var key = userRichSessionKey(row, nodeKey, fallbackSessionId);
    seen.add(key);
    var raw;
    try {
      raw = String((textForRow ? textForRow(nodeKey) : '') || '');
    } catch (_) {
      raw = '';
    }
    var bubble = userRichBubble(row);
    if (!raw.trim() || !bubble || userRichHasNativeContent(bubble)) {
      teardownUserRich(key);
      continue;
    }
    var plan;
    try {
      plan = planUserRich(raw, itemFor);
    } catch (_) {
      plan = {segments: [{kind: 'text', text: raw}], signature: 'plain', quoted: false};
    }
    var state = userRichStates.get(key);
    // A host re-render can replace the bubble (new node) or restore it
    // (display), virtualisation can drop/recreate the container, and the store
    // may arrive after the first paint: each of those breaks the "already in
    // sync" contract and forces a re-render.
    if (state && state.row === row && state.bubble === bubble && state.text === raw &&
        state.signature === plan.signature && state.container &&
        state.container.isConnected && bubble.style.display === 'none' &&
        userRichContainerOf(row) === state.container)
      continue;
    try {
      if (renderUserRich(row, bubble, key, nodeKey, raw, plan)) rendered += 1;
    } catch (error) {
      warnUserRichOnce('user bubble render failed', error);
    }
  }
  var keys = Array.from(userRichStates.keys());
  for (var k = 0; k < keys.length; k++) {
    var entry = userRichStates.get(keys[k]);
    if (!entry) continue;
    if (!seen.has(keys[k]) || !entry.row || !entry.row.isConnected || !entry.container ||
        !entry.container.isConnected)
      teardownUserRich(keys[k]);
  }
  return rendered;
}
