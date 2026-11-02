// ============================== §5c sent user bubble rendering ==============================
// The host renders a sent user message as plain text through the
// `conversation.user.text` factory, and a factory slot cannot be replaced by a
// plugin ("already has a definition"). The plugin therefore keeps the host
// bubble (hidden) as the authoritative plain text - detectSent() and the
// reference lookups still read it - and inserts a sibling container that renders
// the raw snapshot text as Markdown. Everything is re-checked from the 900ms
// tick, so a host re-render heals within one tick.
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

// Insert the Markdown container after the host bubble and hide the bubble. On a
// missing renderer the container still gets the raw text (white-space:pre-wrap),
// so the visible message never disappears.
function renderUserRich(row, bubble, key, nodeKey, raw) {
  if (!row || !bubble || !bubble.parentNode) return false;
  teardownUserRich(key);
  var container = document.createElement('div');
  var className = String(bubble.className || '').replace(/\s+/g, ' ').trim();
  container.className = 'dshAnnoRich' + (className ? ' ' + className : '');
  container.setAttribute('data-dsh-annotate', '');
  container.setAttribute('data-dsh-anno-rich', '');
  container.setAttribute('data-dsh-anno-rich-for', String(nodeKey || ''));
  container.setAttribute('data-text-interaction-source', '');
  var hiddenStyle = bubble.getAttribute('style');
  var mounted = false;
  try {
    mounted = markdownMount(container, markdownKeepBreaks(raw));
  } catch (error) {
    warnUserRichOnce('user bubble Markdown mount failed', error);
    mounted = false;
  }
  if (!mounted) {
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
    nodeKey: String(nodeKey || '')
  });
  return true;
}

function teardownUserRich(key) {
  var state = userRichStates.get(key);
  if (!state) return false;
  userRichStates.delete(key);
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
// spans make the DOM irreversible). The caller should resolve the snapshot once
// and close over it instead of querying per row.
function syncUserRichRows(textForRow, fallbackSessionId) {
  var rows = document.querySelectorAll(USER_ROW_SELECTOR);
  var seen = new Set();
  var rendered = 0;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var nodeKey = row.getAttribute('data-chat-node-key');
    if (!nodeKey) continue;
    var key = userRichSessionKey(row, nodeKey, fallbackSessionId);
    seen.add(key);
    var raw = '';
    try {
      raw = String((textForRow ? textForRow(nodeKey) : '') || '');
    } catch (_) {
      raw = '';
    }
    var bubble = userRichBubble(row);
    if (!raw.trim() || !bubble) {
      teardownUserRich(key);
      continue;
    }
    var state = userRichStates.get(key);
    // A host re-render can replace the bubble (new node) or restore it
    // (display), and virtualisation can drop/recreate our container: each of
    // those breaks the "already in sync" contract and forces a re-render.
    if (state && state.row === row && state.bubble === bubble && state.text === raw &&
        state.container && state.container.isConnected &&
        bubble.style.display === 'none' && userRichContainerOf(row) === state.container)
      continue;
    try {
      if (renderUserRich(row, bubble, key, nodeKey, raw)) rendered += 1;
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
