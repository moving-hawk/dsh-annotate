// ============================ #7 outline rail ============================
// Left-edge minimal navigation rail: turn ticks, coloured annotation dots,
// an expandable outline card, and the reversible hide switch for the host's
// built-in TurnNavigator preview. The pure helpers below are exercised by
// test/outline.test.mjs from source; the factory is appended to the same
// concatenated bundle scope as the other app-* modules (no imports/exports).

// localStorage key for the official-preview switch. Missing/unknown values
// mean "hidden", which is the product default for this plugin.
var OUTLINE_HIDE_KEY = 'dsh-annotate/v1/hide-official-outline';
// localStorage key prefix for one session's starred (bookmarked) turns. The
// list is session scoped on purpose: stars must never leak across sessions.
var OUTLINE_STAR_PREFIX = 'dsh-annotate/v1/starred-turns/';
// Attribute painted on the host's rail wrapper while the preview is hidden.
var OUTLINE_HIDDEN_ATTR = 'data-dsh-anno-hidden-rail';
var OUTLINE_RAIL_WIDTH = 40;
var OUTLINE_ANCHORED_LEFT = 12;
var OUTLINE_MIN_HEIGHT = 140;
var OUTLINE_TICK_PITCH = 10;
var OUTLINE_RAIL_INSET = 1;
var OUTLINE_FADE_PX = 24;
var OUTLINE_CLOSE_DELAY = 180;
var OUTLINE_CLOSE_KEY = 'outlineClose';
var OUTLINE_DEFERRED_TREE_KEY = 'outlineDeferredTree';
var OUTLINE_REFRESH_KEY = 'outlineRefresh';
var OUTLINE_SCROLL_KEY = 'outlineScroll';
var OUTLINE_LOAD_KEY = 'outlineLoad';
var OUTLINE_NAV_LOCK_KEY = 'outlineNavLock';
var OUTLINE_LANDING_FRAME_KEY = 'outlineLanding';
var OUTLINE_FLASH_KEY = 'outlineFlash';
var OUTLINE_POINTER_GUARD_KEY = 'outlinePointerGuard';
var OUTLINE_LOAD_RETRIES = 55;
var OUTLINE_LOAD_RETRY_DELAY = 60;
var OUTLINE_FLASH_RETRIES = 25;
var OUTLINE_FLASH_DELAY = 80;
var OUTLINE_NAV_LOCK_DELAY = 700;
// A lost pointerup (native drag, window blur, touch cancel) must never leave
// the Navigator tree frozen behind a stuck pointer-down flag.
var OUTLINE_POINTER_GUARD_DELAY = 3000;
var OUTLINE_READING_LINE_OFFSET = 80;
// Keyboard scrolling is reader intent exactly like a wheel gesture: it must
// release the landing lock instead of being pulled back to the clicked turn.
var OUTLINE_SCROLL_KEYS = {
  PageUp: true, PageDown: true, Home: true, End: true,
  ArrowUp: true, ArrowDown: true, ' ': true
};
var OUTLINE_EDITABLE_SELECTOR = 'input,textarea,select,[contenteditable]';
var OUTLINE_TURN_TOP_MARGIN = 24;
var OUTLINE_MIN_RATIO = 0.02;
var OUTLINE_MAX_RATIO = 0.98;
var OUTLINE_RESPONSE_LIMIT = 120;
var OUTLINE_COLLAPSE_THRESHOLD = 12;
var OUTLINE_SKIP_PROSE =
    '[data-variant="think"],[data-turn-process-inline],[data-turn-process],' +
    '[data-turn-process-hidden],[data-step-process],[data-chat-group-part="reasoning"],' +
    '[data-code-block-banner],[data-dsh-annotate],.dshAnnoOwn,.dshAnnoDisplayTags,' +
    'sup.dshAnnoTag,[hidden],[aria-hidden="true"],[role="status"],button,script,style';
var OUTLINE_BLOCK_TAGS = /^(?:P|DIV|LI|H[1-6]|BR|PRE|BLOCKQUOTE|TR|TD|TH|SECTION|ARTICLE|HEADER|FOOTER|UL|OL)$/;
// Foreign navigation that must never be mistaken for the turn preview. The
// official rail is a sibling of the transcript (not inside [data-chat-flow])
// and of the Session panel, so those subtrees are excluded.
var OUTLINE_OFFICIAL_SKIP =
    '[data-chat-aside],[data-chat-flow],[data-sidebar],[data-session-panel],' +
    '[data-composer-seat],aside';
var OUTLINE_FLOW_SELECTOR =
    '[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"],' +
    '[data-chat-flow-kind="turn-trigger"],[data-chat-flow-kind="context"],' +
    '[data-chat-flow-kind="system"],[data-chat-flow-kind="assistant"],' +
    '[data-chat-flow-kind="assistant-step"]';

// ---------------------------- pure helpers ----------------------------

function preferredRailScrollBehavior() {
  try {
    if (window && typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return 'auto';
    }
  } catch (_) {
  }
  return 'smooth';
}

function computeRailFollowScroll(opts) {
  var o = opts || {};
  var viewHeight = Number(o.viewHeight) || 0;
  var totalHeight = Number(o.totalHeight) || 0;
  if (!(viewHeight > 0) || !(totalHeight > viewHeight + 1) || o.activeIndex == null)
    return null;
  var activeIndex = Number(o.activeIndex);
  if (!isFinite(activeIndex) || activeIndex < 0) return null;
  var scrollTop = Number(o.scrollTop) || 0;
  var markTop = Number(o.markTop) || 0;
  var markHeight = Number(o.markHeight) || 0;
  var inset = o.inset != null ? Number(o.inset) : OUTLINE_RAIL_INSET;
  var pitch = o.pitch != null ? Number(o.pitch) : OUTLINE_TICK_PITCH;
  var fadePx = o.fadePx != null ? Number(o.fadePx) : OUTLINE_FADE_PX;
  var placed = o.placed === true;
  var center = (markHeight > 0 && (markTop > 0 || activeIndex === 0)) ?
      markTop + markHeight / 2 :
      activeIndex * pitch + inset + pitch / 2;
  if (placed && center >= scrollTop + fadePx && center <= scrollTop + viewHeight - fadePx)
    return null;
  var target = Math.max(0, Math.min(totalHeight - viewHeight, center - viewHeight / 2));
  if (Math.abs(target - scrollTop) <= 0.5) return null;
  return {targetTop: target};
}

function currentOutlineResponseLimit() {
  var val = typeof getPluginSetting === 'function' ? getPluginSetting('outlineResponseLimit') : OUTLINE_RESPONSE_LIMIT;
  return typeof val === 'number' && val > 0 ? val : OUTLINE_RESPONSE_LIMIT;
}

function currentOutlineCollapseThreshold() {
  var val = typeof getPluginSetting === 'function' ? getPluginSetting('outlineCollapseThreshold') : OUTLINE_COLLAPSE_THRESHOLD;
  return typeof val === 'number' && val > 0 ? val : OUTLINE_COLLAPSE_THRESHOLD;
}

// Extract bounded assistant prose from one rendered block while skipping
// reasoning disclosures, process/tool chrome, hidden subtrees, and plugin tags.
function outlineResponseText(block, limit) {
  if (!block) return '';
  if (typeof block.getAttribute === 'function' &&
      block.getAttribute('data-chat-group-part') === 'reasoning') return '';
  if (typeof block.matches === 'function' &&
      block.matches('[data-turn-process-hidden],[hidden]')) return '';
  var cap = typeof limit === 'number' && limit > 0 ? limit : currentOutlineResponseLimit();
  var budget = cap * 3;
  var out = '';
  function walk(node) {
    if (!node || out.length >= budget) return;
    if (node.nodeType === 3) {
      var val = node.nodeValue || '';
      if (val) out += val.slice(0, budget - out.length);
      return;
    }
    if (node.nodeType !== 1) return;
    if (node !== block && typeof node.matches === 'function' &&
        node.matches(OUTLINE_SKIP_PROSE)) return;
    var isBlock = node !== block &&
        OUTLINE_BLOCK_TAGS.test(String(node.tagName || '').toUpperCase());
    if (isBlock && out && !/\s$/.test(out)) out += ' ';
    var children = node.childNodes && node.childNodes.length ? node.childNodes : node.children;
    if (children) {
      for (var i = 0; i < children.length && out.length < budget; i++) walk(children[i]);
    }
    if (isBlock && out && !/\s$/.test(out)) out += ' ';
  }
  walk(block);
  return truncate(normalizeText(out), cap);
}

function outlineNumberOrNull(value) {
  if (value == null || value === '') return null;
  var number = Number(value);
  return isFinite(number) ? number : null;
}

function outlineClampRatio(value) {
  var number = outlineNumberOrNull(value);
  if (number == null) return OUTLINE_MIN_RATIO;
  return Math.max(OUTLINE_MIN_RATIO, Math.min(OUTLINE_MAX_RATIO, number));
}

// localStorage key of one session's starred-turn list. A missing session id
// still gets a real key, so callers never persist under ".../undefined".
function outlineStarKey(sessionId) {
  return OUTLINE_STAR_PREFIX + String(sessionId == null ? '' : sessionId);
}

// Persisted star wire data -> ascending, de-duplicated positive turn numbers.
// A damaged or foreign list (strings, negatives, turn 0, duplicates) is dropped
// instead of guessed at, so one bad write cannot poison the ladder.
function normalizeStarredTurns(raw) {
  var out = [], seen = {};
  if (!Array.isArray(raw)) return out;
  for (var i = 0; i < raw.length; i++) {
    var turn = outlineSafeCount(raw[i]);
    if (turn == null || turn < 1 || seen[turn]) continue;
    seen[turn] = true;
    out.push(turn);
  }
  out.sort(function(left, right) { return left - right; });
  return out;
}

// Annotation colour category: blue=pending question, green=sent question,
// amber=private note. A question counts as sent only once sentAt is stamped.
function outlineKindOf(item) {
  if (!item) return 'pending';
  if (isNote(item)) return 'note';
  return item.sentAt != null ? 'sent' : 'pending';
}

function outlineEmptyCounts() {
  return {pending: 0, sent: 0, note: 0};
}

function outlineAddCount(counts, item) {
  var kind = outlineKindOf(item);
  counts[kind] = (counts[kind] || 0) + 1;
  return counts;
}

function outlineMergeCounts(target, source) {
  if (!source) return target;
  target.pending += source.pending || 0;
  target.sent += source.sent || 0;
  target.note += source.note || 0;
  return target;
}

function outlineTurnNumber(turn) {
  var number = Number(turn && turn.turn);
  return isFinite(number) && number > 0 ? number : 0;
}

// A record belongs to its source turn when the anchor knows it; item.turn is
// only the fallback (unsent questions can be moved to the next turn later).
function outlineItemTurn(item) {
  var anchor = item && item.anchor || {};
  var raw = anchor.sourceTurn;
  if (raw == null || raw === '') raw = item && item.turn;
  var number = Number(raw);
  return isFinite(number) && number > 0 ? number : 0;
}

function outlineAutomationText(value) {
  return /^(?:Agent\s+\S+\s+sent a message:|Background subagent\b|\[(?:Background Task Wakeup|Subagent|System)\b)/i
      .test(normalizeText(value));
}

function outlineHumanText(value) { return !outlineAutomationText(value); }

// A durable human user row outranks nearby notices from the same Turn.
// The host can also mount a human opening as steering with no wake receipt.
function isHumanOutlineTurn(info) {
  var users = info.userTexts || [];
  var steers = info.steeringTexts || [];
  return users.some(outlineHumanText) ||
      (!info.hasTrigger && !users.some(outlineAutomationText) && steers.some(outlineHumanText));
}

function isSubagentTurn(turnInfo) {
  if (!turnInfo || isHumanOutlineTurn(turnInfo)) return false;
  // The host turnOutline projection only populates `prompt` for `source.kind === 'user'`.
  // An unloaded outline entry with an empty prompt is therefore a background/subagent/system turn.
  if (turnInfo.loaded === false && !turnInfo.hasHumanPreview &&
      !normalizeText(turnInfo.promptPreview || '')) return true;
  return turnInfo.hasTrigger === true || turnInfo.hasSystem === true ||
      (turnInfo.userTexts || []).some(outlineAutomationText) ||
      (turnInfo.steeringTexts || []).some(outlineAutomationText);
}

// ---------------------- host turn outline merge ----------------------------
// The host publishes every started turn through the `turnOutline` projection
// (turn, `turn/start` seq, bounded prompt/response previews), independently of
// which turns this client has paged in. The helpers below fold that wire data
// into the DOM-collected turns: a rendered turn keeps its measured anchor and
// previews, an outline-only turn stays addressable through its seq for
// `loadThrough`, and the two degenerate environments (DOM only, outline only)
// both produce a usable ladder.

// A turn number or seq must be a real, non-negative, safe integer. Anything
// else is damage a mark cannot be built or jumped from, so the entry is dropped.
function outlineSafeCount(value) {
  return typeof value === 'number' && isFinite(value) && Number.isSafeInteger(value) &&
      value >= 0 ? value : null;
}

// Structural narrowing of the projection's wire value. `turn`/`seq` are
// load-bearing; the previews are decorative and degrade to ''.
function normalizeTurnOutline(raw) {
  if (!Array.isArray(raw)) return [];
  var out = [], seen = {};
  for (var i = 0; i < raw.length; i++) {
    var entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    var turn = outlineSafeCount(entry.turn);
    var seq = outlineSafeCount(entry.seq);
    if (turn == null || seq == null || seen[turn]) continue;
    seen[turn] = true;
    out.push({
      turn: turn,
      seq: seq,
      prompt: typeof entry.prompt === 'string' ? entry.prompt : '',
      response: typeof entry.response === 'string' ? entry.response : ''
    });
  }
  return out;
}

function outlineSeqOf(turn) {
  return turn ? outlineSafeCount(turn.seq) : null;
}

// One outline-only turn as a rail source: unloaded (no DOM anchor and no
// headings), but carrying its seq and the host previews so the card and the
// tick can describe it before the events are paged in. `userTexts` carries the
// prompt so `mergeOutlineTurns` can still fold automation turns into the
// preceding human turn by text.
function outlineUnloadedTurn(entry) {
  var responseLimit = currentOutlineResponseLimit();
  var prompt = truncate(normalizeText(entry.prompt || ''), responseLimit);
  return {
    turn: entry.turn,
    seq: entry.seq,
    promptPreview: prompt,
    responsePreview: truncate(normalizeText(entry.response || ''), responseLimit),
    headings: [],
    humanInputs: [],
    messageKeys: [],
    userTexts: prompt ? [prompt] : [],
    steeringTexts: [],
    hasTrigger: false,
    hasSystem: false,
    hasHumanPreview: !!prompt,
    topRatio: null,
    element: null,
    loaded: false
  };
}

// Merge the host outline with the DOM-collected turns. A turn present on both
// sides keeps the loaded anchor, headings, keys and previews, taking an outline
// preview only where the DOM's own is empty (a mid-turn window head, or a turn
// whose loaded nodes carry no text yet). Outline-only turns pass through
// unloaded with their seq. Result ascends by turn.
function mergeTurnSources(loadedTurns, outlineEntries) {
  var loaded = Array.isArray(loadedTurns) ? loadedTurns : [];
  var entries = normalizeTurnOutline(outlineEntries);
  var byTurn = {}, seen = {}, out = [], i;
  for (i = 0; i < entries.length; i++) {
    // Turn 0 is not an addressable rail mark; the outline itself starts at 1.
    if (entries[i].turn > 0) byTurn[entries[i].turn] = entries[i];
  }
  for (i = 0; i < loaded.length; i++) {
    var source = loaded[i];
    if (!source) continue;
    var turnNo = Number(source.turn);
    if (!(turnNo > 0) || seen[turnNo]) continue;
    seen[turnNo] = true;
    var entry = byTurn[turnNo];
    var merged = Object.assign({}, source, {
      loaded: true,
      seq: entry ? entry.seq : outlineSeqOf(source)
    });
    var responseLimit = currentOutlineResponseLimit();
    if (!merged.promptPreview && entry && entry.prompt)
      merged.promptPreview = truncate(normalizeText(entry.prompt), responseLimit);
    if (!merged.responsePreview && entry && entry.response)
      merged.responsePreview = truncate(normalizeText(entry.response), responseLimit);
    out.push(merged);
  }
  for (i = 0; i < entries.length; i++) {
    var only = entries[i];
    if (!(only.turn > 0) || seen[only.turn]) continue;
    seen[only.turn] = true;
    out.push(outlineUnloadedTurn(only));
  }
  out.sort(function(left, right) {
    return left.turn - right.turn;
  });
  return out;
}

// Fold a merged source's load state into its human owner: the group counts as
// loaded when any member is, and otherwise keeps the smallest seq (the main
// turn's `turn/start`, or an earlier merged one) as the load-through target.
function mergeOutlineLoadState(owner, source) {
  if (!owner || !source) return;
  if (source.loaded !== false) owner.loaded = true;
  var seq = outlineSeqOf(source);
  if (seq == null) return;
  var current = outlineSeqOf(owner);
  owner.seq = current == null ? seq : Math.min(current, seq);
}

// Project the chronological DOM turns without changing annotation records or
// their source coordinates. A prefix with no known human owner stays intact.
function mergeOutlineTurns(turns) {
  var merged = [], human = null;
  function addHeadings(owner, source) {
    source.headings.forEach(function(heading) {
      owner.headings.push(Object.assign({sourceTurn: source.turn}, heading));
    });
  }
  function addHumanInputs(owner, source) {
    var inputs = Array.isArray(source.humanInputs) ? source.humanInputs : [];
    inputs.forEach(function(input) {
      owner.humanInputs.push(Object.assign({sourceTurn: source.turn}, input));
    });
  }
  turns.forEach(function(turn) {
    if (human && isSubagentTurn(turn)) {
      human.mergedTurns.push(turn);
      addHeadings(human, turn);
      addHumanInputs(human, turn);
      if (turn.responsePreview) human.responsePreview = turn.responsePreview;
      turn.messageKeys.forEach(function(key) {
        if (human.messageKeys.indexOf(key) < 0) human.messageKeys.push(key);
      });
      mergeOutlineLoadState(human, turn);
      return;
    }
    if (isHumanOutlineTurn(turn)) {
      human = Object.assign({}, turn, {headings: [], humanInputs: [], messageKeys: turn.messageKeys.slice(),
        mergedTurns: [], loaded: turn.loaded !== false, seq: outlineSeqOf(turn)});
      addHeadings(human, turn);
      addHumanInputs(human, turn);
      merged.push(human);
    } else {
      merged.push(turn);
    }
  });
  return merged;
}

// Match one record to the closest heading under its turn. An exact heading
// text wins. A messageKey match only counts when unique: several headings in
// one assistant message share that key, and guessing would pin the record to
// the wrong section, so ambiguous records stay at the turn root.
function outlineMatchHeading(headings, item) {
  var list = Array.isArray(headings) ? headings : [];
  if (!list.length) return null;
  var anchor = item && item.anchor || {};
  var wanted = normalizeText(anchor.heading || '');
  var sourceTurn = outlineItemTurn(item);
  function inSource(heading) {
    return heading && (heading.sourceTurn == null || heading.sourceTurn === sourceTurn);
  }
  var i;
  if (wanted) {
    for (i = 0; i < list.length; i++) {
      if (inSource(list[i]) && normalizeText(list[i].text || '') === wanted) return list[i];
    }
  }
  var key = String(anchor.messageKey || '');
  if (!key) return null;
  var found = null;
  var matches = 0;
  for (i = 0; i < list.length; i++) {
    if (!inSource(list[i]) || String(list[i].messageKey || '') !== key) continue;
    found = list[i];
    matches += 1;
  }
  return matches === 1 ? found : null;
}

// Build the outline tree consumed by the card: turns (user first-line
// summary) -> assistant H1/H2/H3 headings -> records. Every node carries its
// own {pending, sent, note} tally. With opts.onlyAnnotated the returned tree
// keeps only turns/headings that carry at least one record; `counts` stays the
// full tally and `visibleCounts` describes the filtered tree. Records whose
// turn was not collected are returned in `orphans` (never silently re-pinned).
function buildOutlineTree(turns, items, opts) {
  var options = opts || {};
  var onlyAnnotated = options.onlyAnnotated === true;
  var turnList = Array.isArray(turns) ? turns : [];
  var itemList = Array.isArray(items) ? items : [];
  var nodes = [];
  var byTurn = {}, bySourceTurn = {};
  var i, j, k;

  for (i = 0; i < turnList.length; i++) {
    var source = turnList[i] || {};
    var turnNo = outlineTurnNumber(source);
    if (!turnNo) continue;
    var node = byTurn[turnNo];
    if (!node) {
      node = byTurn[turnNo] = {
        turn: turnNo,
        promptPreview: normalizeText(source.promptPreview || ''),
        responsePreview: normalizeText(source.responsePreview || ''),
        ratio: outlineNumberOrNull(source.topRatio),
        element: source.element || null,
        loaded: source.loaded !== false,
        seq: outlineSeqOf(source),
        messageKeys: Array.isArray(source.messageKeys) ? source.messageKeys.slice() : [],
        headings: [],
        humanInputs: [],
        items: [],
        counts: outlineEmptyCounts()
      };
      nodes.push(node);
    } else {
      if (!node.promptPreview) node.promptPreview = normalizeText(source.promptPreview || '');
      if (source.responsePreview) node.responsePreview = normalizeText(source.responsePreview);
      if (node.ratio == null) node.ratio = outlineNumberOrNull(source.topRatio);
      if (!node.element) node.element = source.element || null;
      if (source.loaded !== false) node.loaded = true;
      if (node.seq == null) node.seq = outlineSeqOf(source);
      var keys = Array.isArray(source.messageKeys) ? source.messageKeys : [];
      for (k = 0; k < keys.length; k++) {
        if (node.messageKeys.indexOf(keys[k]) < 0) node.messageKeys.push(keys[k]);
      }
    }
    bySourceTurn[turnNo] = node;
    (source.mergedTurns || []).forEach(function(child) { bySourceTurn[child.turn] = node; });
    var headings = Array.isArray(source.headings) ? source.headings : [];
    for (j = 0; j < headings.length; j++) {
      var raw = headings[j] || {};
      var level = Number(raw.level);
      if (!(level >= 1 && level <= 3)) continue;
      var headingId = String(raw.id || '');
      if (!headingId) headingId = turnNo + ':h' + (j + 1);
      var duplicate = false;
      for (k = 0; k < node.headings.length; k++) {
        if (node.headings[k].id === headingId) {
          duplicate = true;
          break;
        }
      }
      if (duplicate) continue;
      node.headings.push({
        id: headingId,
        level: level,
        text: normalizeText(raw.text || ''),
        messageKey: String(raw.messageKey || ''),
        sourceTurn: raw.sourceTurn || turnNo,
        element: raw.element || null,
        ratio: outlineNumberOrNull(raw.topRatio),
        domOrder: outlineNumberOrNull(raw.domOrder),
        items: [],
        counts: outlineEmptyCounts()
      });
    }
    var rawInputs = Array.isArray(source.humanInputs) ? source.humanInputs : [];
    for (j = 0; j < rawInputs.length; j++) {
      var rawInput = rawInputs[j] || {};
      var inputText = normalizeText(rawInput.text || '');
      if (!inputText) continue;
      var inputId = String(rawInput.id || '');
      if (!inputId) inputId = turnNo + ':u' + (j + 1);
      var dupInput = false;
      for (k = 0; k < node.humanInputs.length; k++) {
        if (node.humanInputs[k].id === inputId) {
          dupInput = true;
          break;
        }
      }
      if (dupInput) continue;
      node.humanInputs.push({
        id: inputId,
        text: inputText,
        kind: rawInput.kind === 'steering' ? 'steering' : 'user',
        messageKey: String(rawInput.messageKey || ''),
        sourceTurn: rawInput.sourceTurn || turnNo,
        element: rawInput.element || null,
        domOrder: outlineNumberOrNull(rawInput.domOrder)
      });
    }
  }
  nodes.sort(function(left, right) {
    return left.turn - right.turn;
  });

  var orphans = [];
  for (i = 0; i < itemList.length; i++) {
    var item = itemList[i];
    if (!item || !item.id) continue;
    var owner = bySourceTurn[outlineItemTurn(item)];
    if (!owner) {
      orphans.push(item);
      continue;
    }
    var heading = outlineMatchHeading(owner.headings, item);
    (heading ? heading.items : owner.items).push(item);
    outlineAddCount(owner.counts, item);
    if (heading) outlineAddCount(heading.counts, item);
  }

  for (i = 0; i < nodes.length; i++) {
    nodes[i].items.sort(byCreation);
    for (j = 0; j < nodes[i].headings.length; j++) {
      nodes[i].headings[j].items.sort(byCreation);
    }
  }

  var counts = outlineEmptyCounts();
  for (i = 0; i < nodes.length; i++) outlineMergeCounts(counts, nodes[i].counts);

  var visible = nodes;
  if (onlyAnnotated) {
    visible = [];
    for (i = 0; i < nodes.length; i++) {
      var candidate = nodes[i];
      var kept = [];
      for (j = 0; j < candidate.headings.length; j++) {
        if (candidate.headings[j].items.length) kept.push(candidate.headings[j]);
      }
      if (!candidate.items.length && !kept.length) continue;
      visible.push({
        turn: candidate.turn,
        promptPreview: candidate.promptPreview,
        responsePreview: candidate.responsePreview,
        ratio: candidate.ratio,
        element: candidate.element,
        loaded: candidate.loaded,
        seq: candidate.seq,
        messageKeys: candidate.messageKeys.slice(),
        headings: kept,
        humanInputs: [],
        items: candidate.items.slice(),
        counts: candidate.counts
      });
    }
  }

  var visibleCounts = outlineEmptyCounts();
  for (i = 0; i < visible.length; i++) outlineMergeCounts(visibleCounts, visible[i].counts);

  return {
    turns: visible,
    counts: counts,
    visibleCounts: visibleCounts,
    orphans: orphans,
    onlyAnnotated: onlyAnnotated
  };
}

function outlineRatioFrom(ratios, keys) {
  if (!ratios) return null;
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!Object.prototype.hasOwnProperty.call(ratios, key)) continue;
    var value = outlineNumberOrNull(ratios[key]);
    if (value != null) return value;
  }
  return null;
}

// Rail tick projection (0..1, clamped to [0.02, 0.98] so end marks stay
// clickable). Turn ratios come from collection (turn.topRatio); an annotation
// uses its own measured ratio first, then its heading, then its turn. metrics
// carries the scrollport numbers plus an optional `ratios` lookup keyed by
// `turn:<n>` or `<n>`, `item:<id>` or `<id>`, and heading id.
function computeRailTicks(turns, items, metrics) {
  var m = metrics || {};
  var ratios = m.ratios || null;
  var scrollHeight = outlineNumberOrNull(m.scrollHeight) || 0;
  var clientHeight = outlineNumberOrNull(m.clientHeight) || 0;
  var scrollTop = outlineNumberOrNull(m.scrollTop) || 0;
  var travel = scrollHeight - clientHeight;
  var viewportRatio = travel > 0 ? outlineClampRatio(scrollTop / travel) : OUTLINE_MIN_RATIO;
  var activeOffset = outlineNumberOrNull(m.activeOffset) || 0;
  var activeRatio = travel > 0 ? outlineClampRatio((scrollTop + activeOffset) / travel) : viewportRatio;
  var list = Array.isArray(turns) ? turns : [];
  var itemList = Array.isArray(items) ? items : [];
  var byTurn = {};
  var turnTicks = [];
  var annoTicks = [];
  var i;

  for (i = 0; i < list.length; i++) {
    var number = outlineTurnNumber(list[i]);
    if (!number) continue;
    byTurn[number] = list[i];
    (list[i].mergedTurns || []).forEach(function(child) { byTurn[child.turn] = child; });
  }

  for (i = 0; i < list.length; i++) {
    var turn = list[i];
    var turnNo = outlineTurnNumber(turn);
    if (!turnNo) continue;
    var ratio = outlineRatioFrom(ratios, ['turn:' + turnNo, String(turnNo)]);
    if (ratio == null) ratio = outlineNumberOrNull(turn && turn.topRatio);
    if (ratio == null) continue;
    turnTicks.push({turn: turnNo, ratio: outlineClampRatio(ratio), active: false});
  }
  turnTicks.sort(function(left, right) {
    return left.ratio - right.ratio || left.turn - right.turn;
  });

  var activeTurn = null;
  var explicitActive = outlineSafeCount(m.visibleTurn);
  if (explicitActive != null && explicitActive > 0) {
    for (i = 0; i < turnTicks.length; i++) {
      if (turnTicks[i].turn === explicitActive) {
        activeTurn = explicitActive;
        break;
      }
    }
    if (activeTurn == null && byTurn[explicitActive]) activeTurn = explicitActive;
  }
  if (activeTurn == null) {
    for (i = 0; i < turnTicks.length; i++) {
      if (turnTicks[i].ratio <= activeRatio + 1e-9) activeTurn = turnTicks[i].turn;
    }
    if (activeTurn == null && turnTicks.length) activeTurn = turnTicks[0].turn;
  }
  for (i = 0; i < turnTicks.length; i++)
    turnTicks[i].active = turnTicks[i].turn === activeTurn;

  for (i = 0; i < itemList.length; i++) {
    var item = itemList[i];
    if (!item || !item.id) continue;
    var itemTurn = outlineItemTurn(item);
    if (!itemTurn) continue;
    var parent = byTurn[itemTurn];
    var itemRatio = outlineRatioFrom(ratios, ['item:' + item.id, String(item.id)]);
    if (itemRatio == null) itemRatio = outlineNumberOrNull(item.ratio);
    if (itemRatio == null && parent) {
      var heading = outlineMatchHeading(parent.headings, item);
      if (heading) itemRatio = outlineNumberOrNull(heading.topRatio);
    }
    if (itemRatio == null && parent) itemRatio = outlineNumberOrNull(parent.topRatio);
    if (itemRatio == null) continue;
    annoTicks.push({
      id: String(item.id),
      kind: outlineKindOf(item),
      ratio: outlineClampRatio(itemRatio),
      turn: itemTurn
    });
  }
  annoTicks.sort(function(left, right) {
    if (left.ratio !== right.ratio) return left.ratio - right.ratio;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });

  return {
    turnTicks: turnTicks,
    annoTicks: annoTicks,
    viewportRatio: viewportRatio,
    activeTurn: activeTurn
  };
}

// Locate the host's TurnNavigator rail from the verified structure: a <nav>
// holding one button[data-index] per turn. Our own body-portal UI, the Session
// panel (conversation.chat.aside / sidebar) and transcript content are never
// candidates. The wrapper element is preferred (it contains both the marks and
// the hover preview); otherwise the <nav> itself is returned. Returns null
// when the host has not mounted the rail.
function findOfficialTurnRail(root) {
  var scope = root;
  if (!scope || typeof scope.querySelectorAll !== 'function') {
    scope = document && typeof document.querySelectorAll === 'function' ? document : null;
  }
  if (!scope) return null;
  var navs = scope.querySelectorAll('nav');
  for (var i = 0; i < navs.length; i++) {
    var nav = navs[i];
    if (!nav || typeof nav.closest !== 'function') continue;
    if (nav.closest('[data-dsh-annotate]')) continue;
    if (nav.closest(OUTLINE_OFFICIAL_SKIP)) continue;
    var marks = nav.querySelectorAll('button[data-index]');
    if (!marks || !marks.length) continue;
    var parent = nav.parentElement;
    if (parent && parent.nodeType === 1 && !(nav === parent) &&
        !(document && (parent === document.body || parent === document.documentElement)) &&
        parent.children && parent.children.length === 1)
      return parent;
    return nav;
  }
  return null;
}

function outlineOfficialButtonTurn(label) {
  if (typeof label !== 'string' || !label) return null;
  var explicit = /(?:第\s*(\d+)\s*轮|\bturn\s*#?\s*(\d+)\b)/i.exec(label);
  if (explicit) {
    var parsed = parseInt(explicit[1] || explicit[2], 10);
    return parsed > 0 ? parsed : null;
  }
  // Fallback for non-ZH/EN official locales (e.g. "ターン 3 へ移動", "Zu Runde 3 springen")
  // whose jump aria-label embeds a single positive turn number.
  var nums = label.match(/\d+/g);
  if (nums && nums.length === 1) {
    var single = parseInt(nums[0], 10);
    return single > 0 ? single : null;
  }
  return null;
}

function outlineOfficialButtonEnabled(button) {
  if (!button) return false;
  if (button.disabled === true) return false;
  if (typeof button.hasAttribute === 'function' && button.hasAttribute('disabled')) return false;
  if (typeof button.getAttribute === 'function' && button.getAttribute('aria-disabled') === 'true') return false;
  return true;
}

// Locate the live official TurnNavigator button corresponding to `turnNo`.
// Strategy 1 matches the button's aria-label (supporting ZH/EN and other
// official locales); Strategy 2 falls back to the index of `turnNo` in the
// pre-merge ascending `rawTurns` list against `button[data-index]`.
// Returns null when no enabled button matches.
function findOfficialTurnButton(railRoot, turnNo, rawTurns) {
  if (!railRoot || typeof railRoot.querySelectorAll !== 'function') return null;
  var target = outlineSafeCount(Number(turnNo));
  if (target == null || target < 1) return null;
  var buttons = railRoot.querySelectorAll('button[data-index]');
  if (!buttons || !buttons.length) return null;
  var i, btn, label, matchedTurn;
  // Strategy 1: match aria-label turn number first.
  for (i = 0; i < buttons.length; i++) {
    btn = buttons[i];
    if (!btn || typeof btn.getAttribute !== 'function') continue;
    label = btn.getAttribute('aria-label') || '';
    matchedTurn = outlineOfficialButtonTurn(label);
    if (matchedTurn === target) return outlineOfficialButtonEnabled(btn) ? btn : null;
  }
  // Strategy 2: fall back to data-index matching the pre-merge rawTurns index.
  if (!Array.isArray(rawTurns) || !rawTurns.length) return null;
  var idx = -1;
  for (i = 0; i < rawTurns.length; i++) {
    if (rawTurns[i] && Number(rawTurns[i].turn) === target) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return null;
  var wantedIndex = String(idx);
  for (i = 0; i < buttons.length; i++) {
    btn = buttons[i];
    if (!btn || typeof btn.getAttribute !== 'function') continue;
    if (String(btn.getAttribute('data-index')) === wantedIndex)
      return outlineOfficialButtonEnabled(btn) ? btn : null;
  }
  return null;
}

// ---------------------------- DOM factory ----------------------------

// Body-level floating rail. Purely additive: it owns one portal element plus
// one reversible attribute on the host rail, and never touches the transcript.
function createOutlineRail(host, lifetime, store, actions) {
  var act = actions || {};
  var started = false;
  var settingLoaded = false;
  var railEl = null;
  var ticksEl = null;
  var cardEl = null;
  var treeEl = null;
  var officialEl = null;
  var pinEl = null;
  var starEl = null;
  var filterOnlyEl = null;
  var displayedTurn = null;
  // Starred main turns of the bound session. `starredLoadedSession` keeps the
  // read lazy (and per session): `null` means "not loaded yet for this bind".
  var starredTurns = new Set();
  var starredLoadedSession = null;
  // Shape of the `turnOutline` projection consumed by the last refresh. A
  // session switch into a long conversation commits that projection (and the
  // official rail) after the first pass, so `sync()` compares this signature to
  // notice that outline-only turns arrived and the ladder must be rebuilt.
  var projectionSignatureAtRefresh = '';
  var lastRefreshState = null;
  var openGroups = new Set();
  var summaryEl = null;
  var turnNoEl = null;
  var promptEl = null;
  var ladderSignature = null;
  var treeSignature = null;
  var cardPointerDown = false;
  var railPointerInside = false;
  var railFollow = {placed: false, activeTurn: null, count: 0, height: 0};
  var headingFollow = {id: null, height: 0};
  var deferredTreeRefresh = false;
  var pinned = false;
  var onlyAnnotated = false;
  var hideOfficial = true;
  var hiddenRailEl = null;
  var mountHost = null;
  var mountMode = 'fixed';
  var unlisten = [];
  var cache = {turns: [], rawTurns: [], allTree: null, ticks: null, metrics: null};
  // A jump for an unloaded turn pulses its tick until the paged window has
  // committed the target row. `sessionEpoch` invalidates a late resolution
  // after a rebind or dispose. `navActiveTurn` mirrors official
  // `acceptNavigation`: an explicit click highlights the target bar at once
  // and holds it across the smooth scroll until the reader scrolls again.
  var busyTurn = null;
  var navActiveTurn = null;
  var navLockActive = false;
  var navPreserveLanding = false;
  var navLandingEl = null;
  var navLandingChecks = 0;
  var pendingJump = null;
  var sessionEpoch = 0;
  var loadToken = 0;
  var outlineUnsubscribe = null;
  var outlineSubscribedSession = null;

  var FILTER_ICON = [{tag: 'path', d: 'M2.5 3.5h11l-4.2 5v3.8l-2.6 1.2V8.5l-4.2-5z'}];
  var PIN_ICON = [
    {tag: 'path', d: 'M5.5 3h5l-.8 4 1.8 2H4.5l1.8-2-.8-4z'},
    {tag: 'path', d: 'M8 9v4.5'}
  ];
  var EYE_ON_ICON = [
    {tag: 'path', d: 'M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4z'},
    {tag: 'circle', cx: '8', cy: '8', r: '1.75'}
  ];
  var EYE_OFF_ICON = [
    {tag: 'path', d: 'M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4z'},
    {tag: 'path', d: 'M3 13L13 3'}
  ];
  // Hollow star for "not kept yet"; the filled one is the pressed state.
  var STAR_OUTLINE_PATH = 'M8 2.2l1.76 3.57 3.94.57-2.85 2.78.67 3.92L8 11.18l-3.52 1.85.67-3.92L2.3 6.34l3.94-.57z';
  var STAR_ICON = [{tag: 'path', d: STAR_OUTLINE_PATH}];
  var STAR_FILLED_ICON = [{tag: 'path', d: STAR_OUTLINE_PATH, fill: 'currentColor', stroke: 'none'}];

  function makeElement(tag, className, attributes) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (attributes) {
      Object.keys(attributes).forEach(function(name) {
        element.setAttribute(name, attributes[name]);
      });
    }
    return element;
  }

  function makeSvgIcon(specs) {
    var create = typeof document.createElementNS === 'function' ?
        function(tag) { return document.createElementNS('http://www.w3.org/2000/svg', tag); } :
        function(tag) { return document.createElement(tag); };
    var svg = create('svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < specs.length; i++) {
      var spec = specs[i];
      var node = create(spec.tag);
      Object.keys(spec).forEach(function(name) {
        if (name !== 'tag') node.setAttribute(name, String(spec[name]));
      });
      svg.appendChild(node);
    }
    return svg;
  }

  function clearElement(element) {
    if (!element) return;
    while (element.firstChild) element.removeChild(element.firstChild);
  }

  function currentRoot() {
    // The host adapter selects the main occurrence and returns null while no
    // main transcript is mounted; a page-level query here would adopt an
    // embedded occurrence (child side chat, review) as the outline's subject.
    try {
      if (host && typeof host.currentSessionRoot === 'function')
        return host.currentSessionRoot() || null;
    } catch (_) {
    }
    if (document && typeof document.querySelectorAll === 'function') {
      var roots = document.querySelectorAll('[data-conversation-session]');
      var legacy = null;
      for (var i = 0; i < roots.length; i++) {
        var variant = roots[i].getAttribute('data-conversation-variant');
        if (variant === 'main') return roots[i];
        if (variant === null && !legacy) legacy = roots[i];
      }
      return legacy;
    }
    return null;
  }

  // The scrollport that owns the transcript scroll position. Hosts expose it
  // through host.scrollContainer(); otherwise fall back to the verified DOM
  // attribute on the conversation body.
  function scrollContainer() {
    try {
      if (host && typeof host.scrollContainer === 'function') {
        var fromHost = host.scrollContainer();
        if (fromHost) return fromHost;
      }
    } catch (_) {
    }
    var root = currentRoot();
    if (!root) return null;
    if (typeof root.querySelector === 'function') {
      var inside = root.querySelector('[data-conversation-scroll]');
      if (inside) return inside;
    }
    if (typeof root.closest === 'function') {
      var outside = root.closest('[data-conversation-scroll]');
      if (outside) return outside;
    }
    return null;
  }

  function composerSeat() {
    try {
      if (host && typeof host.composerSeat === 'function') return host.composerSeat();
    } catch (_) {
    }
    return null;
  }

  // ---------------------------- settings ----------------------------

  function readHideSetting() {
    try {
      var raw = localStorage.getItem(OUTLINE_HIDE_KEY);
      if (raw == null || raw === '') return true;
      var value = String(raw).trim().toLowerCase();
      if (value === '0' || value === 'false' || value === 'off') return false;
      if (value === '1' || value === 'true' || value === 'on') return true;
      return true;
    } catch (_) {
      return true;
    }
  }

  function writeHideSetting() {
    try {
      localStorage.setItem(OUTLINE_HIDE_KEY, hideOfficial ? '1' : '0');
    } catch (_) {
    }
  }

  function loadSettingOnce() {
    if (settingLoaded) return;
    settingLoaded = true;
    hideOfficial = readHideSetting();
  }

  // Remove the attribute from the element we painted and from any stray copy
  // (a React remount can leave a detached one behind). This is the only write
  // the plugin performs on host rail markup.
  function clearHiddenRail() {
    if (hiddenRailEl) {
      hiddenRailEl.removeAttribute(OUTLINE_HIDDEN_ATTR);
      hiddenRailEl = null;
    }
    if (document && typeof document.querySelectorAll === 'function') {
      var leftovers = document.querySelectorAll('[' + OUTLINE_HIDDEN_ATTR + ']');
      for (var i = 0; i < leftovers.length; i++) leftovers[i].removeAttribute(OUTLINE_HIDDEN_ATTR);
    }
  }

  function officialRailTarget() {
    var root = currentRoot();
    // No main transcript is mounted (global panel, embedded-only): the plugin
    // owns nothing to hide, and a page-level scan would find an embedded
    // occurrence's rail and paint that occurrence's UI.
    if (!root) return null;
    var found = findOfficialTurnRail(root);
    if (found) return found;
    // The rail normally sits inside the session root; try the scrollport next
    // and fall back to the document only for hosts that portal it elsewhere.
    var scroller = scrollContainer();
    if (scroller && scroller !== root) {
      found = findOfficialTurnRail(scroller);
      if (found) return found;
    }
    found = findOfficialTurnRail(document);
    return found && !ownedByEmbedded(found) ? found : null;
  }

  // An element rendered inside an embedded occurrence (right-sidebar subagent
  // chat, side chat, review) belongs to another Session's transcript.
  function ownedByEmbedded(element) {
    var holder = element && element.closest ? element.closest('[data-conversation-session]') : null;
    return !!holder && holder.getAttribute('data-conversation-variant') === 'embedded';
  }

  function applyOfficialHide() {
    if (!hideOfficial) {
      clearHiddenRail();
      return;
    }
    if (hiddenRailEl && (!hiddenRailEl.parentNode ||
        (document && typeof document.contains === 'function' && !document.contains(hiddenRailEl)))) {
      hiddenRailEl.removeAttribute(OUTLINE_HIDDEN_ATTR);
      hiddenRailEl = null;
    }
    var target = officialRailTarget();
    if (!target) return;
    if (target.closest && target.closest('[data-dsh-annotate]')) return;
    if (hiddenRailEl && hiddenRailEl !== target) {
      hiddenRailEl.removeAttribute(OUTLINE_HIDDEN_ATTR);
      hiddenRailEl = null;
    }
    hiddenRailEl = target;
    // Re-writing an attribute the rail already carries would invalidate style
    // on every tick, so only paint the transition.
    if (target.getAttribute(OUTLINE_HIDDEN_ATTR) !== '1')
      target.setAttribute(OUTLINE_HIDDEN_ATTR, '1');
  }

  function setHideOfficial(next) {
    hideOfficial = next === true;
    lastRefreshState = null;
    writeHideSetting();
    applyOfficialHide();
    updateOfficialState();
  }

  function updateOfficialState() {
    if (!officialEl) return;
    officialEl.className = 'dshAnnoOutlineIconBtn dshAnnoOutlineOfficial' + (hideOfficial ? ' is-active' : '');
    officialEl.setAttribute('aria-checked', hideOfficial ? 'true' : 'false');
    officialEl.setAttribute('aria-label', t(hideOfficial ? 'outline.officialShow' : 'outline.officialHide'));
    officialEl.title = t(hideOfficial ? 'outline.officialShow' : 'outline.officialHide');
    clearElement(officialEl);
    officialEl.appendChild(makeSvgIcon(hideOfficial ? EYE_OFF_ICON : EYE_ON_ICON));
  }

  // ---------------------------- starred turns ----------------------------
  // Turn bookmarks are a per-session list of main turn numbers stored under
  // `dsh-annotate/v1/starred-turns/<sessionId>`. The read is lazy and bound to
  // the current session id, so switching sessions can never inherit another
  // session's stars and a failed write degrades to "not kept".

  function currentStarSession() {
    try {
      if (host && typeof host.sessionId === 'function') return String(host.sessionId() || '');
    } catch (_) {
    }
    return '';
  }

  function readStarredTurns(sessionId) {
    try {
      var raw = localStorage.getItem(outlineStarKey(sessionId));
      if (!raw) return [];
      return normalizeStarredTurns(JSON.parse(raw));
    } catch (_) {
      return [];
    }
  }

  function persistStarredTurns(sessionId) {
    try {
      localStorage.setItem(outlineStarKey(sessionId),
          JSON.stringify(normalizeStarredTurns(Array.from(starredTurns))));
    } catch (_) {
    }
  }

  // Load the current session's list exactly once per bind. `bindSession()`,
  // `refresh()` and the first `isStarred()` all funnel through here.
  function ensureStarredLoaded() {
    var sid = currentStarSession();
    if (starredLoadedSession === sid) return;
    starredLoadedSession = sid;
    starredTurns = new Set(readStarredTurns(sid));
  }

  function isStarred(turnNo) {
    ensureStarredLoaded();
    var number = outlineSafeCount(Number(turnNo));
    return number != null && number > 0 && starredTurns.has(number);
  }

  // Toggle one main turn and repaint both surfaces immediately: the card's star
  // switch (its own state) and the ladder bar (className only, no rebuild).
  function toggleStar(turnNo) {
    var number = outlineSafeCount(Number(turnNo));
    if (number == null || number < 1) return false;
    ensureStarredLoaded();
    if (starredTurns.has(number)) starredTurns.delete(number);
    else starredTurns.add(number);
    lastRefreshState = null;
    persistStarredTurns(currentStarSession());
    updateStarState();
    applyActiveTurn();
    return starredTurns.has(number);
  }

  // Mirror the hovered turn's star on the card switch (hollow/filled + label).
  function updateStarState() {
    if (!starEl) return;
    ensureStarredLoaded();
    var starred = displayedTurn != null && starredTurns.has(Number(displayedTurn));
    starEl.className = 'dshAnnoOutlineIconBtn dshAnnoOutlineStar' + (starred ? ' is-starred' : '');
    starEl.setAttribute('aria-pressed', starred ? 'true' : 'false');
    starEl.setAttribute('aria-label',
        t(starred ? 'outline.unstarTurnAria' : 'outline.starTurn'));
    starEl.setAttribute('title', t(starred ? 'outline.unstarTurn' : 'outline.starTurn'));
    clearElement(starEl);
    starEl.appendChild(makeSvgIcon(starred ? STAR_FILLED_ICON : STAR_ICON));
  }

  // ---------------------------- shell ----------------------------

  function isPositioned(element) {
    if (!element || element.nodeType !== 1) return false;
    var pos = '';
    if (window && typeof window.getComputedStyle === 'function') {
      try {
        var computed = window.getComputedStyle(element);
        pos = computed && computed.position ? String(computed.position) : '';
      } catch (_) {
      }
    }
    if (!pos && element.style && element.style.position)
      pos = String(element.style.position);
    return !!pos && pos !== 'static';
  }

  // Prefer the non-scrolling [data-conversation-content] wrapper so the rail
  // moves with sidebar width transitions in native CSS layout without JS lag.
  // Fall back to another positioned ancestor, then to document.body (fixed).
  function resolveMountTarget() {
    var scroller = scrollContainer();
    var root = currentRoot();
    var content = null;
    if (scroller && typeof scroller.closest === 'function')
      content = scroller.closest('[data-conversation-content]');
    if (!content && root && typeof root.closest === 'function')
      content = root.closest('[data-conversation-content]');
    if (content && isPositioned(content))
      return {container: content, mode: 'absolute'};
    if (content) {
      for (var anc = content.parentElement;
           anc && anc !== document.body && anc !== document.documentElement;
           anc = anc.parentElement) {
        if (isPositioned(anc)) return {container: anc, mode: 'absolute'};
      }
    }
    if (scroller && isPositioned(scroller))
      return {container: scroller, mode: 'absolute'};
    return {container: document && document.body || null, mode: 'fixed'};
  }

  function syncMount() {
    if (!railEl) return false;
    var target = resolveMountTarget();
    var container = target.container;
    if (!container) return false;
    var detached = !railEl.parentNode ||
        (document && typeof document.contains === 'function' && !document.contains(railEl));
    if (detached || railEl.parentNode !== container) {
      if (railEl.parentNode) railEl.parentNode.removeChild(railEl);
      container.appendChild(railEl);
    }
    mountHost = container;
    mountMode = target.mode;
    railEl.className = mountMode === 'absolute' ? 'dshAnnoOutline is-anchored' : 'dshAnnoOutline';
    railEl.style.position = mountMode;
    if (mountMode === 'absolute') railEl.style.left = OUTLINE_ANCHORED_LEFT + 'px';
    return true;
  }

  function ensureRail() {
    if (!document || !document.body) return null;
    if (railEl) {
      syncMount();
      return railEl;
    }

    railEl = makeElement('div', 'dshAnnoOutline', {
      'data-dsh-annotate': '', 'data-dsh-anno-outline': '', 'data-window-drag-exclude': ''
    });
    railEl.setAttribute('role', 'complementary');
    railEl.setAttribute('aria-label', t('outline.railLabel'));
    railEl.style.display = 'none';
    ticksEl = makeElement('nav', 'dshAnnoOutlineTicks', {
      'data-dsh-anno-outline-ticks': '', 'aria-label': t('outline.ticksLabel')
    });
    railEl.appendChild(ticksEl);

    cardEl = makeElement('div', 'dshAnnoOutlineCard', {
      'data-dsh-anno-outline-card': '', 'data-window-drag-exclude': ''
    });
    cardEl.style.display = 'none';
    var head = makeElement('div', 'dshAnnoOutlineHead');
    summaryEl = makeElement('button', 'dshAnnoOutlineTitle', {type: 'button'});
    turnNoEl = makeElement('span', 'dshAnnoOutlineTurnNo');
    promptEl = makeElement('span', 'dshAnnoOutlinePrompt');
    summaryEl.appendChild(turnNoEl);
    summaryEl.appendChild(promptEl);
    summaryEl.addEventListener('click', function() {
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      if (displayedTurn != null) scrollToTurn(displayedTurn);
    });
    head.appendChild(summaryEl);

    var controls = makeElement('div', 'dshAnnoOutlineControls');
    filterOnlyEl = makeElement('button', 'dshAnnoOutlineIconBtn dshAnnoOutlineFilter', {
      type: 'button', 'data-dsh-anno-outline-filter': 'annotated',
      'aria-pressed': 'false', 'aria-label': t('outline.filterOnly'),
      title: t('outline.filterOnly')
    });
    filterOnlyEl.appendChild(makeSvgIcon(FILTER_ICON));
    filterOnlyEl.addEventListener('click', function() {
      onlyAnnotated = !onlyAnnotated;
      treeSignature = null;
      deferredTreeRefresh = false;
      lastRefreshState = null;
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      updateFilterState();
      renderTree();
      positionCard();
    });
    controls.appendChild(filterOnlyEl);

    starEl = makeElement('button', 'dshAnnoOutlineIconBtn dshAnnoOutlineStar', {
      type: 'button', 'data-dsh-anno-outline-star': '',
      'aria-pressed': 'false', 'aria-label': t('outline.starTurn'),
      title: t('outline.starTurn')
    });
    starEl.appendChild(makeSvgIcon(STAR_ICON));
    starEl.addEventListener('click', function() {
      if (displayedTurn == null) return;
      // A tick that held focus schedules the hover-close when the click moves
      // focus into the card; starring the shown turn must not dismiss it.
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      toggleStar(displayedTurn);
    });
    controls.appendChild(starEl);

    pinEl = makeElement('button', 'dshAnnoOutlineIconBtn dshAnnoOutlinePin', {
      type: 'button', 'data-dsh-anno-outline-pin': '',
      'aria-pressed': 'false', 'aria-label': t('outline.pinAria'), title: t('outline.pin')
    });
    pinEl.appendChild(makeSvgIcon(PIN_ICON));
    pinEl.addEventListener('click', function() {
      pinned = !pinned;
      lastRefreshState = null;
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      updatePinState();
    });
    controls.appendChild(pinEl);

    officialEl = makeElement('button', 'dshAnnoOutlineIconBtn dshAnnoOutlineOfficial', {
      type: 'button', 'data-dsh-anno-outline-official': '', role: 'switch',
      'aria-checked': 'true', 'aria-label': t('outline.officialHide')
    });
    officialEl.addEventListener('click', function() { setHideOfficial(!hideOfficial); });
    controls.appendChild(officialEl);

    head.appendChild(controls);
    cardEl.appendChild(head);
    treeEl = makeElement('div', 'dshAnnoOutlineBody', {'data-dsh-anno-outline-body': ''});
    cardEl.appendChild(treeEl);
    railEl.appendChild(cardEl);

    ticksEl.addEventListener('scroll', function() {
      updateTickFades();
      positionCard();
    });
    cardEl.addEventListener('mouseenter', function() { lifetime.cancel(OUTLINE_CLOSE_KEY); });
    cardEl.addEventListener('mousedown', onCardPointerDown);
    cardEl.addEventListener('mouseup', onCardPointerUp);
    railEl.addEventListener('mouseenter', function() {
      railPointerInside = true;
    });
    railEl.addEventListener('mouseleave', function(event) {
      railPointerInside = false;
      scheduleCloseHover(event);
      if (railFollow.activeTurn !== activeTurnNo()) syncTickViewport();
      if (displayedTurn != null && displayedTurn === activeTurnNo()) updateActiveHeading();
    });
    railEl.addEventListener('focusout', scheduleCloseHover);
    railEl.addEventListener('keydown', function(event) {
      if (event.key !== 'Escape' || displayedTurn == null) return;
      event.preventDefault();
      pinned = false;
      updatePinState();
      hidePreview();
    });
    syncMount();
    updatePinState();
    updateFilterState();
    updateOfficialState();
    return railEl;
  }

  function updatePinState() {
    if (!pinEl) return;
    pinEl.className = 'dshAnnoOutlineIconBtn dshAnnoOutlinePin' + (pinned ? ' is-pinned' : '');
    pinEl.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    pinEl.setAttribute('aria-label', t(pinned ? 'outline.unpin' : 'outline.pinAria'));
    pinEl.title = t(pinned ? 'outline.unpin' : 'outline.pin');
  }

  function updateFilterState() {
    if (!filterOnlyEl) return;
    filterOnlyEl.className = 'dshAnnoOutlineIconBtn dshAnnoOutlineFilter' + (onlyAnnotated ? ' is-active' : '');
    filterOnlyEl.setAttribute('aria-pressed', onlyAnnotated ? 'true' : 'false');
    filterOnlyEl.setAttribute('aria-label', t(onlyAnnotated ? 'outline.filterOnlyActive' : 'outline.filterOnly'));
    filterOnlyEl.title = t(onlyAnnotated ? 'outline.filterOnlyActive' : 'outline.filterOnly');
  }

  // Repaint every locale-dependent label after a language switch. The rail chrome
  // is built once, so the state updaters are the only writers of those
  // attributes — including the `aria-label` of the filter button and of the
  // official Navigator switch, which assistive tech reads instead of `title`;
  // invalidating the render signatures makes the cards and ticks rebuild their
  // text instead of being skipped as unchanged.
  function syncLocaleLabels() {
    if (railEl) railEl.setAttribute('aria-label', t('outline.railLabel'));
    if (ticksEl) ticksEl.setAttribute('aria-label', t('outline.ticksLabel'));
    updateStarState();
    updatePinState();
    updateFilterState();
    updateOfficialState();
    lastRefreshState = null;
    treeSignature = null;
    ladderSignature = null;
    refresh({force: true});
  }

  function elementMatchesPseudo(element, selector) {
    if (!element || typeof element.matches !== 'function') return false;
    try {
      return element.matches(selector) === true;
    } catch (_) {
      return false;
    }
  }

  function isOutlineHovered() {
    if (elementMatchesPseudo(railEl, ':hover') || elementMatchesPseudo(cardEl, ':hover'))
      return true;
    if (document && typeof document.querySelectorAll === 'function') {
      var tips = document.querySelectorAll('.dshAnnoTip');
      for (var i = 0; i < tips.length; i++) {
        if (elementMatchesPseudo(tips[i], ':hover')) return true;
      }
    }
    return false;
  }

  function onCardPointerDown() {
    cardPointerDown = true;
    lifetime.cancel(OUTLINE_CLOSE_KEY);
    lifetime.cancel(OUTLINE_POINTER_GUARD_KEY);
    lifetime.later(function() {
      onCardPointerUp();
    }, OUTLINE_POINTER_GUARD_DELAY, OUTLINE_POINTER_GUARD_KEY);
  }

  function flushDeferredTreeRefresh() {
    if (!deferredTreeRefresh || cardPointerDown) return;
    deferredTreeRefresh = false;
    if (displayedTurn != null) renderTree();
  }

  function onCardPointerUp() {
    lifetime.cancel(OUTLINE_POINTER_GUARD_KEY);
    if (!cardPointerDown) return;
    cardPointerDown = false;
    if (deferredTreeRefresh) {
      lifetime.cancel(OUTLINE_DEFERRED_TREE_KEY);
      lifetime.later(flushDeferredTreeRefresh, 0, OUTLINE_DEFERRED_TREE_KEY);
    }
  }

  function showPreview(turn) {
    lifetime.cancel(OUTLINE_CLOSE_KEY);
    if (pinned) return;
    if (displayedTurn !== turn) {
      openGroups.clear();
      treeSignature = null;
      deferredTreeRefresh = false;
      headingFollow = {id: null, height: 0};
      displayedTurn = turn;
      renderTree();
    }
    cardEl.style.display = 'grid';
    // The star switch mirrors the turn this card describes, not the active one.
    updateStarState();
    positionCard();
  }

  function hidePreview() {
    displayedTurn = null;
    openGroups.clear();
    treeSignature = null;
    deferredTreeRefresh = false;
    headingFollow = {id: null, height: 0};
    lifetime.cancel(OUTLINE_DEFERRED_TREE_KEY);
    lifetime.cancel(OUTLINE_POINTER_GUARD_KEY);
    if (cardEl) cardEl.style.display = 'none';
    hideItemPreview();
  }

  function scheduleCloseHover(event) {
    var related = event && event.relatedTarget;
    var relatedEl = related && related.nodeType === 3 ? related.parentElement : related;
    if (relatedEl && railEl && typeof railEl.contains === 'function' && railEl.contains(relatedEl)) {
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      return;
    }
    if (relatedEl && typeof relatedEl.closest === 'function' && relatedEl.closest('.dshAnnoTip')) {
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      return;
    }
    lifetime.cancel(OUTLINE_CLOSE_KEY);
    lifetime.later(function() {
      if (pinned || cardPointerDown || isOutlineHovered()) return;
      var active = document && document.activeElement;
      if (active && railEl && typeof railEl.contains === 'function' &&
          railEl.contains(active) && elementMatchesPseudo(active, ':focus-visible')) return;
      hidePreview();
    }, OUTLINE_CLOSE_DELAY, OUTLINE_CLOSE_KEY);
  }

  // ---------------------------- placement ----------------------------

  function railBox() {
    var scroller = scrollContainer();
    if (!scroller || typeof scroller.getBoundingClientRect !== 'function') return null;
    var box = scroller.getBoundingClientRect();
    if (!box || !(Number(box.width) > 0) || !(Number(box.height) > 0)) return null;
    var viewWidth = window && Number(window.innerWidth) || Number(box.width) || 0;
    var viewHeight = window && Number(window.innerHeight) || Number(box.height) || 0;
    var top = Math.max(8, Number(box.top) + 8);
    var bottom = Math.min(Number(box.bottom), viewHeight) - 8;
    var seat = composerSeat();
    if (seat && typeof seat.getBoundingClientRect === 'function') {
      var seatBox = seat.getBoundingClientRect();
      if (seatBox && Number(seatBox.top) > top) bottom = Math.min(bottom, Number(seatBox.top) - 8);
    }
    var height = bottom - top;
    if (!(height >= OUTLINE_MIN_HEIGHT)) return null;
    var left = Math.max(8, Math.min(Number(box.left) + 6, viewWidth - OUTLINE_RAIL_WIDTH - 8));
    return {top: top, left: left, height: height, viewWidth: viewWidth};
  }

  function readInlineStyleProp(el, name) {
    if (!el || !el.style) return '';
    if (typeof el.style.getPropertyValue === 'function')
      return String(el.style.getPropertyValue(name) || '').trim();
    return el.style[name] != null ? String(el.style[name]).trim() : '';
  }

  function syncStyleProp(el, name, value) {
    if (!value || !el || !el.style || typeof el.style.setProperty !== 'function') return;
    if (readInlineStyleProp(el, name) !== value) el.style.setProperty(name, value);
  }

  function syncRailViewportVars() {
    var scroller = scrollContainer();
    if (!scroller || !railEl) return;
    var vpHeight = readInlineStyleProp(scroller, '--dsh-conversation-viewport-height');
    if (!vpHeight) {
      var clientH = Number(scroller.clientHeight);
      if (isFinite(clientH) && clientH > 0) vpHeight = Math.round(clientH) + 'px';
    }
    syncStyleProp(railEl, '--dsh-conversation-viewport-height', vpHeight);

    var composerHeight = readInlineStyleProp(scroller, '--dsh-composer-height');
    if (!composerHeight) {
      var seat = composerSeat();
      if (seat) {
        var seatH = seat.offsetHeight != null ? Number(seat.offsetHeight) : NaN;
        if (!(seatH > 0) && typeof seat.getBoundingClientRect === 'function') {
          var seatRect = seat.getBoundingClientRect();
          if (seatRect && seatRect.height != null) {
            var rectH = Number(seatRect.height);
            if (isFinite(rectH) && (rectH > 0 || (rectH >= 0 && !(seatH >= 0)))) seatH = rectH;
          }
        }
        if (isFinite(seatH) && seatH >= 0) composerHeight = Math.round(seatH) + 'px';
      }
    }
    syncStyleProp(railEl, '--dsh-composer-height', composerHeight);
  }

  function positionRail() {
    if (!railEl) return false;
    if (!syncMount()) {
      hideRail();
      return false;
    }
    var box = railBox();
    if (!box) {
      hideRail();
      return false;
    }
    railEl.style.display = 'block';
    if (mountMode === 'absolute') {
      var hostRect = mountHost && typeof mountHost.getBoundingClientRect === 'function' ?
          mountHost.getBoundingClientRect() : null;
      var localTop = hostRect ? (box.top - Number(hostRect.top || 0)) : box.top;
      if (mountHost && mountHost === scrollContainer())
        localTop += Number(mountHost.scrollTop) || 0;
      localTop = Math.max(0, localTop);
      var availWidth = hostRect && Number(hostRect.width) > 0 ?
          Number(hostRect.width) : box.viewWidth;
      railEl.style.position = 'absolute';
      railEl.style.top = Math.round(localTop) + 'px';
      railEl.style.left = OUTLINE_ANCHORED_LEFT + 'px';
      railEl.style.height = Math.round(box.height) + 'px';
      cardEl.style.maxWidth = Math.max(0, availWidth - OUTLINE_ANCHORED_LEFT - OUTLINE_RAIL_WIDTH - 14) + 'px';
    } else {
      railEl.style.position = 'fixed';
      railEl.style.top = Math.round(box.top) + 'px';
      railEl.style.left = Math.round(box.left) + 'px';
      railEl.style.height = Math.round(box.height) + 'px';
      cardEl.style.maxWidth = Math.max(0, box.viewWidth - box.left - OUTLINE_RAIL_WIDTH - 14) + 'px';
    }
    syncRailViewportVars();
    railEl.setAttribute('data-dsh-anno-outline-ready', '');
    syncTickViewport();
    positionCard();
    return true;
  }

  function positionCard() {
    if (!cardEl || displayedTurn == null || cardEl.style.display === 'none') return;
    var mark = ticksEl.querySelector('[data-dsh-anno-outline-tick="' + displayedTurn + '"]');
    if (!mark) return;
    var frame = railEl.getBoundingClientRect();
    var viewport = ticksEl.getBoundingClientRect();
    var marker = mark.getBoundingClientRect();
    var middle = Math.min(viewport.bottom, Math.max(viewport.top, marker.top + marker.height / 2));
    var maxTop = Math.max(0, frame.height - cardEl.offsetHeight);
    cardEl.style.top = Math.round(Math.min(maxTop, Math.max(0, middle - frame.top - 15))) + 'px';
  }

  function hideRail() {
    if (!railEl) return;
    railEl.style.display = 'none';
    railEl.removeAttribute('data-dsh-anno-outline-ready');
    railFollow = {placed: false, activeTurn: null, count: 0, height: 0};
    setClassFlag(ticksEl, 'is-fade-top', false);
    setClassFlag(ticksEl, 'is-fade-bottom', false);
  }

  // ---------------------------- collection ----------------------------

  function withinRoot(element, root) {
    if (!element || typeof element.closest !== 'function') return true;
    var holder = element.closest('[data-conversation-session]');
    return !holder || holder === root;
  }

  function elementTurn(element) {
    if (!element || typeof element.getAttribute !== 'function') return 0;
    var own = parseInt(element.getAttribute('data-chat-turn') || '', 10);
    if (own > 0) return own;
    var holder = typeof element.closest === 'function' ?
        element.closest('[data-chat-turn]') : null;
    var inherited = holder ? parseInt(holder.getAttribute('data-chat-turn') || '', 10) : 0;
    return inherited > 0 ? inherited : 0;
  }

  function rowText(row) {
    var inner = row && row.innerText;
    if (typeof inner === 'string' && inner.trim()) return normalizeText(inner);
    return normalizeText(row && row.textContent);
  }

  function measureScrollerMetrics(scroller) {
    if (!scroller || typeof scroller.getBoundingClientRect !== 'function') return null;
    var box = scroller.getBoundingClientRect();
    if (!box) return null;
    var height = Number(box.height) || 0;
    var scrollHeight = Number(scroller.scrollHeight) || height;
    var clientHeight = Number(scroller.clientHeight) || height;
    var scrollTop = Number(scroller.scrollTop) || 0;
    return {
      top: Number(box.top) || 0,
      height: height,
      scrollHeight: scrollHeight,
      clientHeight: clientHeight,
      scrollTop: scrollTop,
      travel: scrollHeight - clientHeight
    };
  }

  // Content offset of one element inside the scrollport, as a fraction of the
  // scrollable travel. A collapsed/hidden element reports a zero box and is
  // left unmeasured (null) rather than pinned to a fabricated position.
  function contentRatio(element, scroller, scrollerMetrics) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    var metrics = scrollerMetrics !== undefined ? scrollerMetrics : measureScrollerMetrics(scroller);
    if (!metrics || !(metrics.travel > 0)) return null;
    var rect = element.getBoundingClientRect();
    if (!rect) return null;
    if (!(rect.width || rect.height || rect.top || rect.bottom)) return null;
    return (Number(rect.top) - metrics.top + metrics.scrollTop) / metrics.travel;
  }

  function measureMetrics(scroller) {
    if (!scroller) return {scrollTop: 0, scrollHeight: 0, clientHeight: 0, visibleTurn: null};
    var box = typeof scroller.getBoundingClientRect === 'function' ?
        scroller.getBoundingClientRect() : null;
    var boxHeight = box && Number(box.height) || 0;
    var clientHeight = Number(scroller.clientHeight) || boxHeight;
    return {
      scrollTop: Number(scroller.scrollTop) || 0,
      scrollHeight: Number(scroller.scrollHeight) || boxHeight,
      clientHeight: clientHeight,
      activeOffset: Math.min(OUTLINE_READING_LINE_OFFSET, clientHeight > 0 ? clientHeight * 0.25 : OUTLINE_READING_LINE_OFFSET),
      visibleTurn: readVisibleTurn(cache.turns, scroller)
    };
  }

  // Resolve the active turn directly from live transcript DOM geometry (like
  // official `ChatViewport.readVisibleTurn`): the last mounted turn whose top
  // sits at or above the reading line (`scrollerTop + 80`), or the latest
  // loaded turn when the scrollport is already at the floor.
  function readVisibleTurn(turns, scroller) {
    if (!scroller || !Array.isArray(turns) || !turns.length ||
        typeof scroller.getBoundingClientRect !== 'function') return null;
    var box = scroller.getBoundingClientRect();
    if (!box || !(Number(box.height) > 0)) return null;
    var clientHeight = Number(scroller.clientHeight) || Number(box.height) || 0;
    var scrollHeight = Number(scroller.scrollHeight) || clientHeight;
    var scrollTop = Number(scroller.scrollTop) || 0;
    var travel = scrollHeight - clientHeight;
    var readingLine = Number(box.top) + Math.min(OUTLINE_READING_LINE_OFFSET,
        clientHeight > 0 ? clientHeight * 0.25 : OUTLINE_READING_LINE_OFFSET);
    var firstLoaded = null;
    var lastLoaded = null;
    var active = null;
    var measured = 0;
    for (var i = 0; i < turns.length; i++) {
      var turn = turns[i];
      if (!turn || turn.loaded === false) continue;
      var el = turnElement(turn.turn);
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      var rect = el.getBoundingClientRect();
      if (!rect || !(rect.width || rect.height || rect.top || rect.bottom)) continue;
      measured += 1;
      if (firstLoaded == null) firstLoaded = turn.turn;
      lastLoaded = turn.turn;
      if (Number(rect.top) <= readingLine + 0.5) active = turn.turn;
    }
    if (!measured) return null;
    if (travel > 0 && scrollTop >= travel - 24 && lastLoaded != null) return lastLoaded;
    return active != null ? active : firstLoaded;
  }

  // ChatNodeSeat labels durable rows with the node kind and Turn index. Use
  // user/steering bubble text for legacy automation prefixes and use the
  // structural trigger kind even when its collapsible body is not mounted.
  // Only assistant Markdown contributes H1/H2/H3 headings.
  function collectTurns(root, scroller, prequeriedFlowNodes) {
    var turns = [];
    if (!root || typeof root.querySelectorAll !== 'function') return turns;
    var byTurn = {};
    var rowOwned = {};
    var domOrder = 0;
    var scrollerMetrics = measureScrollerMetrics(scroller);

    function ensure(number) {
      if (!byTurn[number]) {
        byTurn[number] = {
          turn: number,
          promptPreview: '',
          responsePreview: '',
          headings: [],
          humanInputs: [],
          messageKeys: [],
          userTexts: [],
          steeringTexts: [],
          hasTrigger: false,
          hasSystem: false,
          hasHumanPreview: false,
          topRatio: null,
          element: null,
          loaded: true,
          seq: null
        };
        turns.push(byTurn[number]);
      }
      return byTurn[number];
    }

    function noteMessageKey(node, key) {
      if (key && node.messageKeys.indexOf(key) < 0) node.messageKeys.push(key);
    }

    // Single document-order traversal across input rows and assistant blocks so
    // humanInputs and headings record their true relative timeline order.
    var flowNodes = prequeriedFlowNodes || root.querySelectorAll(OUTLINE_FLOW_SELECTOR);
    var seen = new Set();
    var i;
    for (i = 0; i < flowNodes.length; i++) {
      var flowNode = flowNodes[i];
      if (!withinRoot(flowNode, root)) continue;
      var flowKind = flowNode.getAttribute('data-chat-flow-kind');
      if (flowKind === 'assistant' || flowKind === 'assistant-step') {
        if (flowNode.getAttribute('data-chat-group-part') === 'reasoning') continue;
        var blockTurn = elementTurn(flowNode);
        if (!blockTurn) continue;
        var owner = ensure(blockTurn);
        if (!owner.element) owner.element = flowNode;
        if (owner.topRatio == null) owner.topRatio = contentRatio(flowNode, scroller, scrollerMetrics);
        noteMessageKey(owner, flowNode.getAttribute('data-chat-node-key') || '');
        var replyPreview = outlineResponseText(flowNode);
        if (replyPreview) owner.responsePreview = replyPreview;
        var headings = flowNode.querySelectorAll('h1,h2,h3');
        for (var j = 0; j < headings.length; j++) {
          var heading = headings[j];
          if (seen.has(heading)) continue;
          seen.add(heading);
          if (!withinRoot(heading, root)) continue;
          if (typeof heading.closest === 'function' && heading.closest('[data-variant="think"]')) continue;
          var holder = typeof heading.closest === 'function' ?
              heading.closest('[data-chat-flow-kind="assistant"],' +
                  '[data-chat-flow-kind="assistant-step"]') : flowNode;
          var headingTurn = elementTurn(holder || flowNode);
          if (!headingTurn) continue;
          var headingOwner = ensure(headingTurn);
          var messageKey = (holder || flowNode).getAttribute('data-chat-node-key') || '';
          noteMessageKey(headingOwner, messageKey);
          var level = parseInt(String(heading.tagName || '').slice(1), 10);
          var textValue = normalizeText(
              typeof heading.innerText === 'string' && heading.innerText.trim() ?
                  heading.innerText : heading.textContent);
          if (!(level >= 1 && level <= 3) || !textValue) continue;
          var sequence = headingOwner.headings.length + 1;
          headingOwner.headings.push({
            id: (messageKey || ('t' + headingTurn)) + ':' + level + ':' + sequence,
            level: level,
            text: truncate(textValue, 120),
            messageKey: messageKey,
            element: heading,
            topRatio: contentRatio(heading, scroller, scrollerMetrics),
            domOrder: ++domOrder
          });
        }
        continue;
      }

      var turnNo = elementTurn(flowNode);
      if (!turnNo) continue;
      var node = ensure(turnNo);
      var input = flowKind === 'user' || flowKind === 'steering';
      var body = input && flowNode.querySelector('[data-message-bubble]');
      var preview = rowText(body || flowNode);
      if (flowKind === 'user') node.userTexts.push(preview);
      else if (flowKind === 'steering') node.steeringTexts.push(preview);
      else if (flowKind === 'turn-trigger') node.hasTrigger = true;
      else node.hasSystem = true;
      var human = input && outlineHumanText(preview);
      var preferred = human && !node.hasHumanPreview;
      var firstRow = !rowOwned[turnNo];
      rowOwned[turnNo] = true;
      if (preferred) node.hasHumanPreview = true;
      if (preferred || (!node.promptPreview && preview)) node.promptPreview = truncate(preview, 120);
      if (preferred || firstRow || !node.element) node.element = flowNode;
      var rowKey = flowNode.getAttribute('data-chat-node-key') || '';
      noteMessageKey(node, rowKey);
      if (preferred || firstRow || node.topRatio == null)
        node.topRatio = contentRatio(flowNode, scroller, scrollerMetrics);
      if (human && preview) {
        var inputSeq = node.humanInputs.length + 1;
        node.humanInputs.push({
          id: (rowKey || ('t' + turnNo)) + ':u:' + inputSeq,
          text: truncate(preview, currentOutlineResponseLimit()),
          kind: flowKind === 'steering' ? 'steering' : 'user',
          messageKey: rowKey,
          element: flowNode,
          domOrder: ++domOrder
        });
      }
    }

    // A rendered turn row is proof the turn is loaded, even when its input and
    // assistant nodes fall outside the collected kinds. It feeds the unloaded
    // determination and gives legacy rows a scroll target.
    var rowsAll = root.querySelectorAll('[data-chat-turn]');
    for (i = 0; i < rowsAll.length; i++) {
      var anyRow = rowsAll[i];
      if (!withinRoot(anyRow, root)) continue;
      var anyTurn = elementTurn(anyRow);
      if (!anyTurn) continue;
      var anyNode = ensure(anyTurn);
      if (!anyNode.element) anyNode.element = anyRow;
      noteMessageKey(anyNode, anyRow.getAttribute('data-chat-node-key') || '');
      if (anyNode.topRatio == null) anyNode.topRatio = contentRatio(anyRow, scroller, scrollerMetrics);
    }

    turns.sort(function(left, right) {
      return left.turn - right.turn;
    });
    return turns;
  }

  // ---------------------------- card rendering ----------------------------

  function makeKindDot(kind) {
    return makeElement('span', 'dshAnnoOutlineDot is-' + kind,
        {'data-anno-kind': kind, 'aria-hidden': 'true'});
  }

  function previewItem(item, element) {
    if (!item || !element) return;
    if (act && typeof act.previewItem === 'function') {
      try {
        act.previewItem(item, element);
      } catch (_) {
      }
    }
  }

  function leavePreview(element, event) {
    if (act && typeof act.leavePreview === 'function') {
      try {
        act.leavePreview(element, event);
      } catch (_) {
      }
    }
  }

  function hideItemPreview() {
    if (act && typeof act.hidePreview === 'function') {
      try {
        act.hidePreview();
      } catch (_) {
      }
    }
  }

  function resolveStoreItem(item) {
    if (!item || !item.id) return item;
    if (store && typeof store.get === 'function') {
      var latest = store.get(item.id);
      if (latest) return latest;
    }
    return item;
  }

  function makePill(item) {
    var kind = outlineKindOf(item);
    var button = makeElement('button', 'dshAnnoOutlineItem is-' + kind, {
      type: 'button', 'data-dsh-anno-outline-item': String(item.id), 'data-anno-kind': kind
    });
    button.textContent = item.id;
    button.addEventListener('mousedown', function() {
      onCardPointerDown();
      hideItemPreview();
    });
    button.addEventListener('mouseup', onCardPointerUp);
    button.addEventListener('mouseenter', function() { previewItem(resolveStoreItem(item), button); });
    button.addEventListener('mouseleave', function(event) { leavePreview(button, event); });
    button.addEventListener('click', function(event) {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      onCardPointerUp();
      lifetime.cancel(OUTLINE_CLOSE_KEY);
      hideItemPreview();
      jumpToItem(resolveStoreItem(item), button);
    });
    button.addEventListener('contextmenu', function(event) {
      event.preventDefault();
      event.stopPropagation();
      hideItemPreview();
      openReaderItem(resolveStoreItem(item), button);
    });
    return button;
  }

  function renderItems(items, key) {
    var group = makeElement('div', 'dshAnnoOutlineItems');
    var list = makeElement('div', 'dshAnnoOutlinePills');
    items.forEach(function(item) { list.appendChild(makePill(item)); });
    if (items.length >= currentOutlineCollapseThreshold()) {
      var counts = outlineEmptyCounts();
      items.forEach(function(item) { outlineAddCount(counts, item); });
      var toggle = makeElement('button', 'dshAnnoOutlineDisclosure', {
        type: 'button', 'data-dsh-anno-outline-disclosure': key,
        'aria-label': t('outline.disclosureAria', {count: items.length})
      });
      ['pending', 'sent', 'note'].forEach(function(kind) {
        if (!counts[kind]) return;
        var badge = makeElement('span', 'dshAnnoOutlineBadge is-' + kind, {'data-anno-kind': kind});
        badge.appendChild(makeKindDot(kind));
        var number = makeElement('span');
        number.textContent = String(counts[kind]);
        badge.appendChild(number);
        toggle.appendChild(badge);
      });
      function syncDisclosure() {
        var open = openGroups.has(key);
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        list.hidden = !open;
      }
      toggle.addEventListener('click', function() {
        lifetime.cancel(OUTLINE_CLOSE_KEY);
        if (openGroups.has(key)) openGroups.delete(key);
        else openGroups.add(key);
        treeSignature = null;
        syncDisclosure();
        positionCard();
      });
      syncDisclosure();
      group.appendChild(toggle);
    }
    group.appendChild(list);
    return group;
  }

  function resolveHeadingElement(heading) {
    if (!heading) return null;
    if (isElementLive(heading.element)) return heading.element;
    if (cache.allTree && Array.isArray(cache.allTree.turns)) {
      for (var i = 0; i < cache.allTree.turns.length; i++) {
        var list = cache.allTree.turns[i].headings || [];
        for (var j = 0; j < list.length; j++) {
          if (list[j].id === heading.id && isElementLive(list[j].element))
            return list[j].element;
        }
      }
    }
    return heading.element || null;
  }

  function resolveInputElement(input) {
    if (!input) return null;
    if (isElementLive(input.element)) return input.element;
    var root = currentRoot();
    if (input.messageKey && root && typeof root.querySelector === 'function') {
      var found = root.querySelector('[data-chat-node-key="' + input.messageKey + '"]');
      if (isElementLive(found)) return found;
    }
    return input.element || null;
  }

  function renderTurnNode(turn, showResponse) {
    var wrap = makeElement('div', 'dshAnnoOutlineTurn', {'data-dsh-anno-outline-turn': String(turn.turn)});
    if (showResponse) {
      var preview = makeElement('div', 'dshAnnoOutlineResponse', {'data-dsh-anno-outline-response': ''});
      preview.textContent = turn.responsePreview;
      wrap.appendChild(preview);
    }
    if (turn.items.length) wrap.appendChild(renderItems(turn.items, 'root'));
    var extraInputs = Array.isArray(turn.humanInputs) && turn.humanInputs.length > 1 ?
        turn.humanInputs.slice(1) : [];
    var entries = [];
    turn.headings.forEach(function(heading, index) {
      entries.push({entryType: 'heading', node: heading, domOrder: heading.domOrder, seq: index});
    });
    extraInputs.forEach(function(input, index) {
      entries.push({entryType: 'input', node: input, domOrder: input.domOrder, seq: index});
    });
    if (extraInputs.length && turn.headings.length) {
      entries.sort(function(left, right) {
        var leftHas = left.domOrder != null;
        var rightHas = right.domOrder != null;
        if (leftHas && rightHas && left.domOrder !== right.domOrder)
          return left.domOrder - right.domOrder;
        if (left.entryType !== right.entryType)
          return left.entryType === 'heading' ? -1 : 1;
        return left.seq - right.seq;
      });
    }
    entries.forEach(function(entry) {
      if (entry.entryType === 'input') {
        var input = entry.node;
        var inputRow = makeElement('div', 'dshAnnoOutlineUserInput', {
          'data-dsh-anno-outline-user-input': input.id, 'data-input-kind': input.kind
        });
        var inputBtn = makeElement('button', 'dshAnnoOutlineUserInputText', {
          type: 'button', title: input.text
        });
        var mark = makeElement('span', 'dshAnnoOutlineUserInputMark', {'aria-hidden': 'true'});
        mark.textContent = '↳';
        var label = makeElement('span', 'dshAnnoOutlineUserInputLabel');
        label.textContent = input.text;
        inputBtn.appendChild(mark);
        inputBtn.appendChild(label);
        inputBtn.addEventListener('click', function() {
          clearNavLock(false);
          scrollToTurnElement(resolveInputElement(input));
        });
        inputRow.appendChild(inputBtn);
        wrap.appendChild(inputRow);
        return;
      }
      var heading = entry.node;
      var row = makeElement('div', 'dshAnnoOutlineHeading is-level-' + heading.level, {
        'data-dsh-anno-outline-heading': heading.id, 'data-level': String(heading.level)
      });
      var button = makeElement('button', 'dshAnnoOutlineHeadingText', {type: 'button', title: heading.text});
      button.textContent = heading.text || ('H' + heading.level);
      button.addEventListener('click', function() {
        lifetime.cancel(OUTLINE_CLOSE_KEY);
        scrollToElement(resolveHeadingElement(heading));
      });
      row.appendChild(button);
      if (heading.items.length) row.appendChild(renderItems(heading.items, heading.id));
      wrap.appendChild(row);
    });
    return wrap;
  }

  function activeTurnNo() {
    if (navActiveTurn != null) return navActiveTurn;
    if (cache.ticks && cache.ticks.activeTurn != null) return cache.ticks.activeTurn;
    return cache.turns.length ? cache.turns[0].turn : null;
  }

  function treeItemSignature(item) {
    return [item.id, outlineKindOf(item), item.updatedAt || 0, item.note || ''];
  }

  function buildTreeSignature(current, view, extraInputs, showResponse, showHint) {
    return JSON.stringify([
      displayedTurn,
      onlyAnnotated,
      current.promptPreview || '',
      showResponse ? (view.responsePreview || '') : '',
      view.loaded !== false,
      showHint,
      currentOutlineCollapseThreshold(),
      Array.from(openGroups).sort(),
      view.items.map(treeItemSignature),
      view.headings.map(function(node) {
        return [node.id, node.level, node.text || '', node.domOrder, node.items.map(treeItemSignature)];
      }),
      extraInputs.map(function(input) {
        return [input.id, input.kind, input.text || '', input.messageKey || '', input.domOrder];
      })
    ]);
  }

  function renderTree() {
    if (!treeEl || displayedTurn == null || !cache.allTree) return;
    var current = cache.allTree.turns.find(function(node) { return node.turn === displayedTurn; });
    if (!current) {
      if (cardPointerDown) {
        deferredTreeRefresh = true;
        return;
      }
      hidePreview();
      return;
    }
    var promptText = current.promptPreview ||
        t('outline.turnFallback', {turn: current.turn});
    var view = onlyAnnotated ? Object.assign({}, current, {
      headings: current.headings.filter(function(node) { return node.items.length; }),
      humanInputs: []
    }) : current;
    var extraInputs = Array.isArray(view.humanInputs) && view.humanInputs.length > 1 ?
        view.humanInputs.slice(1) : [];
    var showResponse = !onlyAnnotated && !view.headings.length && !extraInputs.length && !!view.responsePreview;
    // An unloaded turn has no headings by construction; the hint tells the
    // reader that the tick (or the title) pages its history in first.
    var showHint = view.loaded === false && !view.headings.length && !extraInputs.length;
    var nextTreeSignature = buildTreeSignature(current, view, extraInputs, showResponse, showHint);
    var hasTreeDom = !!(treeEl.firstChild ||
        (treeEl.childNodes && treeEl.childNodes.length > 0) ||
        (treeEl.children && treeEl.children.length > 0));
    if (treeSignature === nextTreeSignature && hasTreeDom) {
      updateActiveHeading(current);
      return;
    }
    if (cardPointerDown && hasTreeDom) {
      deferredTreeRefresh = true;
      return;
    }
    deferredTreeRefresh = false;
    turnNoEl.textContent = '#' + current.turn;
    promptEl.textContent = promptText;
    summaryEl.title = current.promptPreview ? ('#' + current.turn + ' ' + current.promptPreview) : promptText;
    clearElement(treeEl);
    headingFollow = {id: null, height: 0};
    if (view.items.length || view.headings.length || extraInputs.length || showResponse || showHint) {
      treeEl.style.display = '';
      var turnNode = renderTurnNode(view, showResponse);
      if (showHint) {
        var hint = makeElement('div', 'dshAnnoOutlineLoadHint', {'data-dsh-anno-outline-load-hint': ''});
        hint.textContent = t('outline.loadHint');
        turnNode.appendChild(hint);
      }
      treeEl.appendChild(turnNode);
    } else if (onlyAnnotated) {
      treeEl.style.display = '';
      var empty = makeElement('div', 'dshAnnoOutlineEmpty');
      empty.textContent = t('outline.empty');
      treeEl.appendChild(empty);
    } else {
      treeEl.style.display = 'none';
    }
    treeSignature = nextTreeSignature;
    updateActiveHeading(current);
  }

  function renderTicks() {
    if (!ticksEl || !cache.allTree) return;
    var turns = cache.allTree.turns;
    var signature = JSON.stringify(turns.map(function(turn) {
      var counts = turn.counts;
      return [turn.turn, turn.promptPreview, !!counts.pending, !!counts.sent, !!counts.note,
        turn.loaded !== false];
    }));
    // The host refreshes during streaming; do not replace the pointer or
    // keyboard target when the ladder itself has not changed.
    if (signature !== ladderSignature) {
      var scrollTop = ticksEl.scrollTop || 0;
      clearElement(ticksEl);
      turns.forEach(function(turn) { ticksEl.appendChild(makeTurnTick(turn)); });
      ticksEl.scrollTop = scrollTop;
      ladderSignature = signature;
    }
    applyActiveTurn();
  }

  function tickClassName(turnNo, loaded, active) {
    return 'dshAnnoOutlineTick' + (loaded ? '' : ' is-unloaded') +
        (turnNo === busyTurn ? ' is-busy' : '') + (isStarred(turnNo) ? ' is-starred' : '') +
        (active ? ' is-active' : '');
  }

  function makeTurnTick(turn) {
    var loaded = turn.loaded !== false;
    var button = makeElement('button', 'dshAnnoOutlineTick', {
      type: 'button', 'data-dsh-anno-outline-tick': String(turn.turn),
      'data-loaded': loaded ? 'true' : 'false',
      'aria-label': t('outline.tickAria', {turn: turn.turn}) +
          (turn.promptPreview ? ' · ' + turn.promptPreview : '') +
          (loaded ? '' : t('outline.tickUnloaded'))
    });
    button.className = tickClassName(turn.turn, loaded, false);
    if (turn.turn === busyTurn) button.setAttribute('aria-busy', 'true');
    ['pending', 'sent', 'note'].forEach(function(kind) {
      if (turn.counts[kind]) button.appendChild(makeKindDot(kind));
    });
    function show() { showPreview(turn.turn); }
    button.addEventListener('mouseenter', show);
    button.addEventListener('focus', show);
    // Put card controls in the tab path without making pointer hover steal focus.
    button.addEventListener('keydown', function(event) {
      if (event.key !== 'ArrowRight' || displayedTurn !== turn.turn || typeof summaryEl.focus !== 'function') return;
      event.preventDefault();
      summaryEl.focus();
    });
    button.addEventListener('click', function() { scrollToTurn(turn.turn); });
    return button;
  }

  function setClassFlag(element, token, enabled) {
    if (!element || !token) return;
    if (element.classList && typeof element.classList.contains === 'function' &&
        typeof element.classList.add === 'function' && typeof element.classList.remove === 'function') {
      var has = element.classList.contains(token);
      if (enabled && !has) element.classList.add(token);
      else if (!enabled && has) element.classList.remove(token);
      return;
    }
    var parts = String(element.className || '').split(/\s+/).filter(Boolean);
    var idx = parts.indexOf(token);
    if (enabled && idx < 0) {
      parts.push(token);
      element.className = parts.join(' ');
    } else if (!enabled && idx >= 0) {
      parts.splice(idx, 1);
      element.className = parts.join(' ');
    }
  }

  function updateTickFades() {
    if (!ticksEl) return;
    var viewHeight = Number(ticksEl.clientHeight) || 0;
    var turns = cache.allTree && cache.allTree.turns ? cache.allTree.turns : [];
    var count = turns.length;
    var totalHeight = Number(ticksEl.scrollHeight) ||
        (count ? count * OUTLINE_TICK_PITCH + OUTLINE_RAIL_INSET * 2 : 0);
    var top = Number(ticksEl.scrollTop) || 0;
    var scrollable = viewHeight > 0 && totalHeight > viewHeight + 1;
    setClassFlag(ticksEl, 'is-fade-top', scrollable && top > 1);
    setClassFlag(ticksEl, 'is-fade-bottom', scrollable && top < totalHeight - viewHeight - 1);
  }

  function scrollContainerTo(el, top, behavior) {
    if (!el) return;
    if (typeof el.scrollTo === 'function') {
      try {
        el.scrollTo({top: top, behavior: behavior});
        return;
      } catch (_) {
      }
    }
    el.scrollTop = top;
  }

  function syncTickViewport() {
    if (!railEl || railEl.style.display === 'none' || !ticksEl || !cache.allTree) return;
    var viewHeight = Number(ticksEl.clientHeight) || 0;
    if (!(viewHeight > 0)) {
      railFollow.activeTurn = null;
      railFollow.count = 0;
      railFollow.height = 0;
      updateTickFades();
      return;
    }
    var turns = cache.allTree.turns || [];
    var count = turns.length;
    var totalHeight = Number(ticksEl.scrollHeight) ||
        (count ? count * OUTLINE_TICK_PITCH + OUTLINE_RAIL_INSET * 2 : 0);
    updateTickFades();
    var active = activeTurnNo();
    var activeIndex = -1;
    if (active != null) {
      for (var i = 0; i < turns.length; i++) {
        if (turns[i] && turns[i].turn === active) {
          activeIndex = i;
          break;
        }
      }
    }
    if (railFollow.placed &&
        (railPointerInside || elementMatchesPseudo(ticksEl, ':hover') || elementMatchesPseudo(cardEl, ':hover'))) {
      return;
    }
    if (railFollow.placed && railFollow.activeTurn === active &&
        railFollow.count === count && railFollow.height === viewHeight) {
      return;
    }
    var wasPlaced = railFollow.placed;
    var behavior = (!wasPlaced || count !== railFollow.count || viewHeight !== railFollow.height) ?
        'instant' :
        preferredRailScrollBehavior();
    railFollow = {placed: true, activeTurn: active, count: count, height: viewHeight};
    if (activeIndex >= 0) {
      var activeMark = typeof ticksEl.querySelector === 'function' ?
          ticksEl.querySelector('[data-dsh-anno-outline-tick="' + active + '"]') : null;
      var markTop = activeMark ? Number(activeMark.offsetTop) || 0 : 0;
      var markHeight = activeMark ? Number(activeMark.offsetHeight) || 0 : 0;
      var plan = computeRailFollowScroll({
        activeIndex: activeIndex,
        count: count,
        viewHeight: viewHeight,
        totalHeight: totalHeight,
        scrollTop: Number(ticksEl.scrollTop) || 0,
        markTop: markTop,
        markHeight: markHeight,
        inset: OUTLINE_RAIL_INSET,
        pitch: OUTLINE_TICK_PITCH,
        fadePx: OUTLINE_FADE_PX,
        placed: wasPlaced
      });
      if (plan) {
        scrollContainerTo(ticksEl, plan.targetTop, behavior);
        updateTickFades();
      }
    }
  }

  function applyActiveTurn() {
    var active = activeTurnNo();
    if (!ticksEl) return;
    var marks = ticksEl.querySelectorAll('[data-dsh-anno-outline-tick]');
    for (var i = 0; i < marks.length; i++) {
      var turnNo = Number(marks[i].getAttribute('data-dsh-anno-outline-tick'));
      var loaded = marks[i].getAttribute('data-loaded') !== 'false';
      var isActive = turnNo === active;
      marks[i].className = tickClassName(turnNo, loaded, isActive);
      if (isActive) marks[i].setAttribute('aria-current', 'true');
      else marks[i].removeAttribute('aria-current');
      if (turnNo === busyTurn) marks[i].setAttribute('aria-busy', 'true');
      else marks[i].removeAttribute('aria-busy');
    }
    syncTickViewport();
  }

  function updateActiveHeading(current) {
    if (displayedTurn == null || !cache.allTree || !cache.metrics) return;
    var metrics = cache.metrics;
    var travel = metrics.scrollHeight - metrics.clientHeight;
    var target = travel > 0 ? (metrics.scrollTop + metrics.activeOffset) / travel : null;
    /** @type {OutlineHeadingNode|null} */
    var heading = null;
    if (target != null && displayedTurn === activeTurnNo()) {
      var turn = current || cache.allTree.turns.find(function(node) { return node.turn === displayedTurn; });
      if (turn) turn.headings.forEach(function(node) {
        if (node.ratio != null && node.ratio <= target && (!heading || node.ratio >= heading.ratio)) heading = node;
      });
    }
    var rows = treeEl.querySelectorAll('[data-dsh-anno-outline-heading]');
    var activeRow = null;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var active = heading && heading.id === row.getAttribute('data-dsh-anno-outline-heading');
      if (active) activeRow = row;
      row.className = 'dshAnnoOutlineHeading is-level-' + row.getAttribute('data-level') + (active ? ' is-active' : '');
    }
    if (!treeEl || displayedTurn !== activeTurnNo()) {
      headingFollow = {id: null, height: 0};
      return;
    }
    var treeViewHeight = Number(treeEl.clientHeight) || 0;
    var treeTotalHeight = Number(treeEl.scrollHeight) || 0;
    if (!(treeViewHeight > 0) || !(treeTotalHeight > treeViewHeight + 1)) {
      headingFollow = {id: null, height: treeViewHeight};
      return;
    }
    if (railPointerInside || elementMatchesPseudo(cardEl, ':hover')) return;
    var activeId = heading ? heading.id : null;
    if (!activeRow || !activeId) {
      headingFollow = {id: null, height: treeViewHeight};
      return;
    }
    if (headingFollow.id === activeId && headingFollow.height === treeViewHeight) return;
    headingFollow = {id: activeId, height: treeViewHeight};
    var rowTop = Number(activeRow.offsetTop) || 0;
    var rowHeight = Number(activeRow.offsetHeight) || 0;
    if (rowHeight > 0 && activeRow.offsetParent && activeRow.offsetParent !== treeEl &&
        activeRow.offsetParent === treeEl.offsetParent) {
      rowTop -= Number(treeEl.offsetTop) || 0;
    } else if (!(rowHeight > 0) && typeof activeRow.getBoundingClientRect === 'function' &&
        typeof treeEl.getBoundingClientRect === 'function') {
      var rowRect = activeRow.getBoundingClientRect();
      var treeRect = treeEl.getBoundingClientRect();
      if (rowRect && treeRect && Number(rowRect.height) > 0 && Number(treeRect.height) > 0) {
        rowTop = Number(rowRect.top) - Number(treeRect.top) + (Number(treeEl.scrollTop) || 0);
        rowHeight = Number(rowRect.height);
      }
    }
    var currentTop = Number(treeEl.scrollTop) || 0;
    if (rowTop >= currentTop + 12 && rowTop + rowHeight <= currentTop + treeViewHeight - 12) return;
    var center = rowTop + rowHeight / 2;
    var maxTreeScroll = Math.max(0, treeTotalHeight - treeViewHeight);
    var targetTop = Math.max(0, Math.min(maxTreeScroll, center - treeViewHeight / 2));
    if (Math.abs(targetTop - currentTop) <= 0.5) return;
    scrollContainerTo(treeEl, targetTop, preferredRailScrollBehavior());
  }

  // ---------------------------- actions ----------------------------

  function isElementLive(element) {
    if (!element) return false;
    if (element.isConnected === false) return false;
    if (document && typeof document.contains === 'function' && !document.contains(element)) return false;
    return true;
  }

  function scrollToElement(element) {
    if (!element) return;
    clearNavLock(false);
    if (act && typeof act.scrollToElement === 'function') {
      try {
        act.scrollToElement(element);
        return;
      } catch (_) {
      }
    }
    if (typeof element.scrollIntoView === 'function')
      element.scrollIntoView({block: 'start', behavior: 'smooth'});
  }

  function flashOutlineElement(element) {
    if (!element) return;
    if (act && typeof act.flashElement === 'function') {
      try {
        act.flashElement(element);
      } catch (_) {
      }
    }
  }

  function desiredTurnScrollTop(element, scroller) {
    if (!scroller || !element || typeof scroller.getBoundingClientRect !== 'function' ||
        typeof element.getBoundingClientRect !== 'function') return null;
    var scrollerRect = scroller.getBoundingClientRect();
    var elemRect = element.getBoundingClientRect();
    if (!scrollerRect || !elemRect) return null;
    if (!(elemRect.width || elemRect.height || elemRect.top || elemRect.bottom)) return null;
    var scrollHeight = Number(scroller.scrollHeight) || 0;
    var clientHeight = Number(scroller.clientHeight) || Number(scrollerRect.height) || 0;
    var maxScroll = Math.max(0, scrollHeight - clientHeight);
    if (!(maxScroll > 0)) return null;
    var currentTop = Number(scroller.scrollTop) || 0;
    var targetTop = Math.max(0, Math.min(maxScroll,
        currentTop + (Number(elemRect.top) - Number(scrollerRect.top)) - OUTLINE_TURN_TOP_MARGIN));
    return {
      scroller: scroller,
      targetTop: targetTop,
      currentTop: currentTop,
      scrollHeight: scrollHeight
    };
  }

  function applyTurnScrollTop(info) {
    var scroller = info.scroller;
    if (typeof scroller.scrollTo === 'function') {
      try {
        scroller.scrollTo({top: info.targetTop, behavior: 'instant'});
      } catch (_) {
        scroller.scrollTop = info.targetTop;
      }
    } else if (typeof scroller.scrollTop === 'number') {
      scroller.scrollTop = info.targetTop;
    } else {
      return false;
    }
    return true;
  }

  // Align a turn near the top of the scrollport (mirroring official
  // `ChatViewport.scrollToTurn` -> `align(row, 24, turn)` with instant
  // positioning so long jumps do not trigger mid-flight history prepends or
  // conflict with a smooth scroll animation).
  function alignTurnToTop(element) {
    var info = desiredTurnScrollTop(element, scrollContainer());
    if (!info) return false;
    return applyTurnScrollTop(info);
  }

  function ensureAligned(element) {
    if (!isElementLive(element)) return false;
    var info = desiredTurnScrollTop(element, scrollContainer());
    if (!info) return false;
    if (Math.abs(info.targetTop - info.currentTop) <= 2) return true;
    return applyTurnScrollTop(info);
  }

  // Verify the instant landing across the next two animation frames in case
  // host scroll-follow, paging preservation, or layout shifts pull scrollTop
  // back on the first jump. Any reader wheel/touch gesture cancels this at once.
  function scheduleLandingCheck(element) {
    lifetime.cancel(OUTLINE_LANDING_FRAME_KEY);
    navLandingEl = element;
    navLandingChecks = 2;
    function step() {
      if (!navLandingEl || !isElementLive(navLandingEl)) {
        navLandingEl = null;
        navLandingChecks = 0;
        return;
      }
      ensureAligned(navLandingEl);
      navLandingChecks -= 1;
      if (navLandingChecks > 0) lifetime.frame(OUTLINE_LANDING_FRAME_KEY, step);
      else navLandingEl = null;
    }
    lifetime.frame(OUTLINE_LANDING_FRAME_KEY, step);
  }

  function scrollToTurnElement(element) {
    if (!element) return;
    var aligned = alignTurnToTop(element);
    if (aligned) {
      scheduleLandingCheck(element);
    } else {
      lifetime.cancel(OUTLINE_LANDING_FRAME_KEY);
      navLandingEl = null;
      navLandingChecks = 0;
      if (typeof element.scrollIntoView === 'function')
        element.scrollIntoView({block: 'start', behavior: 'instant'});
    }
    flashOutlineElement(element);
  }

  // If the host auto-prepends older history or resets scrollTop right after a
  // fallback jump, re-align the target element so the clicked turn stays put.
  // Skipped when the jump was delegated to the official TurnNavigator so we
  // never fight the host's own scroll controller.
  function preserveNavLanding() {
    if (!navLockActive || !navPreserveLanding || (navActiveTurn == null && !navLandingEl)) return;
    var el = isElementLive(navLandingEl) ? navLandingEl :
        (navActiveTurn != null ? turnElement(navActiveTurn) : null);
    if (!el) return;
    ensureAligned(el);
  }

  function clearNavLock(clearTurn) {
    lifetime.cancel(OUTLINE_NAV_LOCK_KEY);
    lifetime.cancel(OUTLINE_LANDING_FRAME_KEY);
    navLockActive = false;
    navPreserveLanding = false;
    navLandingEl = null;
    navLandingChecks = 0;
    if (clearTurn) navActiveTurn = null;
  }

  // Lock the clicked turn as active immediately (mirroring official
  // `reading.acceptNavigation`) so the bar elongates without waiting for
  // scroll events or mouseout, and hold it through any layout settle window.
  function acceptNavigation(turnNo, preserveLanding) {
    var number = outlineSafeCount(Number(turnNo));
    if (number == null || number < 1) return;
    navActiveTurn = number;
    navLockActive = true;
    navPreserveLanding = preserveLanding !== false;
    if (cache.ticks) cache.ticks.activeTurn = number;
    applyActiveTurn();
    updateActiveHeading();
    lifetime.cancel(OUTLINE_NAV_LOCK_KEY);
    lifetime.later(function() {
      preserveNavLanding();
      navLockActive = false;
      navPreserveLanding = false;
    }, OUTLINE_NAV_LOCK_DELAY, OUTLINE_NAV_LOCK_KEY);
  }

  function onReaderScrollIntent() {
    if (!navLockActive && navActiveTurn == null && !navLandingEl) return;
    clearNavLock(true);
  }

  // PageUp/PageDown/Home/End/Arrow/space scroll the reader from the keyboard.
  // A composer or text field owns those keys, so they are not reader intent.
  function onReaderKeyIntent(event) {
    if (!event || !OUTLINE_SCROLL_KEYS[event.key]) return;
    var target = event.target;
    if (target && typeof target.closest === 'function' &&
        target.closest(OUTLINE_EDITABLE_SELECTOR)) return;
    onReaderScrollIntent();
  }

  function turnElement(turnNo) {
    var root = currentRoot();
    var i, j;
    for (i = 0; i < cache.turns.length; i++) {
      var turn = cache.turns[i];
      if (!turn || turn.turn !== turnNo) continue;
      if (isElementLive(turn.element)) return turn.element;
      if (turn.headings && turn.headings.length) {
        for (j = 0; j < turn.headings.length; j++) {
          if (isElementLive(turn.headings[j] && turn.headings[j].element))
            return turn.headings[j].element;
        }
      }
      var merged = turn.mergedTurns || [];
      for (j = 0; j < merged.length; j++) {
        if (merged[j] && isElementLive(merged[j].element)) return merged[j].element;
      }
    }
    if (root && typeof root.querySelector === 'function') {
      var found = root.querySelector('[data-chat-turn="' + turnNo + '"]');
      if (isElementLive(found)) return found;
      var entry = turnEntry(turnNo);
      if (entry) {
        if (entry.turn !== turnNo) {
          var ownerEl = root.querySelector('[data-chat-turn="' + entry.turn + '"]');
          if (isElementLive(ownerEl)) return ownerEl;
        }
        var children = entry.mergedTurns || [];
        for (j = 0; j < children.length; j++) {
          if (!children[j]) continue;
          var childEl = root.querySelector('[data-chat-turn="' + children[j].turn + '"]');
          if (isElementLive(childEl)) return childEl;
        }
      }
    }
    return null;
  }

  // The rail group that owns a turn number: the human main turn or the
  // automation turn merged into it. Its seq/element is what a jump uses.
  function turnEntry(turnNo) {
    for (var i = 0; i < cache.turns.length; i++) {
      var turn = cache.turns[i];
      if (!turn) continue;
      if (turn.turn === turnNo) return turn;
      var merged = turn.mergedTurns || [];
      for (var j = 0; j < merged.length; j++)
        if (merged[j] && merged[j].turn === turnNo) return turn;
    }
    return null;
  }

  function setBusy(turnNo) {
    busyTurn = turnNo;
    applyActiveTurn();
  }

  function tryConsumeOlder() {
    if (!host || typeof host.consumeOlder !== 'function') return false;
    try {
      return host.consumeOlder() === true;
    } catch (_) {
      return false;
    }
  }

  function scheduleDelegatedFlash(turnNo, epochAtStart, attempt) {
    if (epochAtStart !== sessionEpoch) return;
    var el = turnElement(turnNo);
    if (el) {
      lifetime.cancel(OUTLINE_FLASH_KEY);
      flashOutlineElement(el);
      return;
    }
    if (attempt >= OUTLINE_FLASH_RETRIES) return;
    lifetime.cancel(OUTLINE_FLASH_KEY);
    lifetime.later(function() {
      scheduleDelegatedFlash(turnNo, epochAtStart, attempt + 1);
    }, OUTLINE_FLASH_DELAY, OUTLINE_FLASH_KEY);
  }

  // Delegate to the live official TurnNavigator button whenever available so
  // host `ChatView` handles restore-anchor release, paging and scrolling
  // natively; otherwise fall back to instant alignment or `loadThrough`.
  function scrollToTurn(turnNo) {
    var entry = turnEntry(turnNo);
    var targetTurn = entry ? entry.turn : turnNo;
    var officialBtn = findOfficialTurnButton(officialRailTarget(), targetTurn, cache.rawTurns);
    if (officialBtn && typeof officialBtn.click === 'function') {
      pendingJump = null;
      lifetime.cancel(OUTLINE_LOAD_KEY);
      lifetime.cancel(OUTLINE_LANDING_FRAME_KEY);
      lifetime.cancel(OUTLINE_FLASH_KEY);
      navLandingEl = null;
      navLandingChecks = 0;
      if (busyTurn != null) setBusy(null);
      acceptNavigation(targetTurn, false);
      var delegated = false;
      try {
        officialBtn.click();
        delegated = true;
      } catch (_) {
      }
      if (delegated) {
        scheduleDelegatedFlash(targetTurn, sessionEpoch, 0);
        return;
      }
    }
    var target = turnElement(targetTurn);
    if (target) {
      pendingJump = null;
      lifetime.cancel(OUTLINE_LOAD_KEY);
      lifetime.cancel(OUTLINE_FLASH_KEY);
      if (busyTurn != null) setBusy(null);
      acceptNavigation(targetTurn);
      scrollToTurnElement(target);
      return;
    }
    if (!entry) return;
    var seq = outlineSeqOf(entry);
    if (seq == null) return;
    var load = host && typeof host.loadThrough === 'function' ? host.loadThrough : null;
    if (!load) return;
    var epochAtStart = sessionEpoch;
    var token = ++loadToken;
    // A superseded jump must not wake up later and land its old turn.
    lifetime.cancel(OUTLINE_LOAD_KEY);
    pendingJump = {turn: entry.turn, epoch: epochAtStart, token: token};
    var pendingLoad;
    try {
      pendingLoad = load.call(host, seq);
    } catch (_) {
      pendingLoad = null;
    }
    function current() { return epochAtStart === sessionEpoch && token === loadToken; }
    if (pendingLoad && typeof pendingLoad.then === 'function') {
      setBusy(entry.turn);
      Promise.resolve(pendingLoad).then(function(loaded) {
        if (!current()) return;
        // An explicit refusal is final: never burn the ~3.3s retry window on a
        // page the host already told us it cannot load.
        if (loaded === false) {
          pendingJump = null;
          setBusy(null);
          return;
        }
        tryConsumeOlder();
        refresh();
        landTurn(entry.turn, epochAtStart, token, 0);
      }, function() {
        if (!current()) return;
        pendingJump = null;
        setBusy(null);
      });
      return;
    }
    // A loader that did not hand back a promise (older host) still lets the
    // regular refresh find the row.
    setBusy(entry.turn);
    tryConsumeOlder();
    refresh();
    landTurn(entry.turn, epochAtStart, token, 0);
  }

  // The host commits the paged window asynchronously after `loadThrough`
  // settles; keep consuming any pending page and retry across a bounded window
  // (~3.3s) before clearing the busy state without a jump.
  function landTurn(turnNo, epochAtStart, token, attempt) {
    if (!pendingJump || epochAtStart !== sessionEpoch || token !== loadToken) return;
    tryConsumeOlder();
    var element = turnElement(turnNo);
    if (element) {
      pendingJump = null;
      lifetime.cancel(OUTLINE_LOAD_KEY);
      setBusy(null);
      acceptNavigation(turnNo);
      scrollToTurnElement(element);
      return;
    }
    if (attempt >= OUTLINE_LOAD_RETRIES) {
      pendingJump = null;
      setBusy(null);
      return;
    }
    lifetime.cancel(OUTLINE_LOAD_KEY);
    lifetime.later(function() {
      if (epochAtStart !== sessionEpoch || token !== loadToken) return;
      tryConsumeOlder();
      refresh();
      landTurn(turnNo, epochAtStart, token, attempt + 1);
    }, OUTLINE_LOAD_RETRY_DELAY, OUTLINE_LOAD_KEY);
  }

  function jumpToItem(item, element) {
    if (!item) return;
    clearNavLock(false);
    if (act && typeof act.jumpToItem === 'function') {
      try {
        act.jumpToItem(item, element);
      } catch (_) {
      }
    }
  }

  function openReaderItem(item, element) {
    if (!item) return;
    if (act && typeof act.openReader === 'function') {
      try {
        act.openReader(item, element);
      } catch (_) {
      }
    }
  }

  // ---------------------------- refresh / lifecycle ----------------------------

  function scheduleRefresh(delay, force) {
    lifetime.cancel(OUTLINE_REFRESH_KEY);
    lifetime.later(function() {
      refresh(force ? {force: true} : undefined);
    }, typeof delay === 'number' ? delay : 120, OUTLINE_REFRESH_KEY);
  }

  function releaseOutlineSubscription() {
    if (!outlineUnsubscribe) {
      outlineSubscribedSession = null;
      return;
    }
    try {
      outlineUnsubscribe();
    } catch (_) {
    }
    outlineUnsubscribe = null;
    outlineSubscribedSession = null;
  }

  // Idempotently bind the host's turnOutline change feed to the current
  // session. The subscription itself is session-scoped in the host adapter, so
  // a rebind's lifetime reset already released the old stream; clearing our
  // record here keeps the new session from being mistaken for the old one.
  function ensureOutlineSubscription() {
    if (!host || typeof host.subscribeTurnOutline !== 'function') return;
    var sid;
    try {
      sid = host.sessionId ? String(host.sessionId() || '') : '';
    } catch (_) {
      sid = '';
    }
    if (outlineSubscribedSession === sid) return;
    releaseOutlineSubscription();
    try {
      var unsubscribe = host.subscribeTurnOutline(function() {
        scheduleRefresh(120);
      });
      if (typeof unsubscribe === 'function') {
        outlineUnsubscribe = unsubscribe;
        outlineSubscribedSession = sid;
      }
    } catch (_) {
    }
  }

  // Called by the composition root after a session rebind; safe to call on
  // every decoration pass (the binding is a no-op for the same session id).
  function bindSession() {
    ensureOutlineSubscription();
    // A rebind may land before the first refresh; loading here keeps the very
    // first painted ladder already carrying this session's stars.
    ensureStarredLoaded();
  }

  function outlineEntries() {
    try {
      if (host && typeof host.turnOutline === 'function') {
        var entries = host.turnOutline();
        if (Array.isArray(entries)) return entries;
      }
    } catch (_) {
    }
    return [];
  }

  // Stable signature of the projection's addressable turns (turn + seq only):
  // the previews change on every streaming frame, so they must not read as a
  // structural change here.
  function projectionSignature(entries) {
    var list = Array.isArray(entries) ? entries : [];
    var out = '';
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || typeof entry !== 'object') continue;
      var turn = outlineSafeCount(entry.turn);
      var seq = outlineSafeCount(entry.seq);
      if (turn == null || seq == null) continue;
      out += (out ? ',' : '') + turn + ':' + seq;
    }
    return out;
  }

  // Is any turn row already committed? A long session paints its rows after the
  // switch, so this is the cheap proof that the empty first pass is stale.
  function domHasTurnRows() {
    var root = currentRoot();
    return !!(root && typeof root.querySelector === 'function' && root.querySelector('[data-chat-turn]'));
  }

  // The mount target is resolved from the live layout (sidebar width, content
  // wrapper), so a re-resolved container means the rail must be re-anchored.
  // In a settled session whose mountHost is still attached to the document and
  // belongs to the current session root, skip resolveMountTarget() to avoid
  // triggering window.getComputedStyle() on every tick.
  function mountIsStale() {
    if (mountHost) {
      var inDoc = !document || typeof document.contains !== 'function' || document.contains(mountHost);
      if (inDoc) {
        var root = currentRoot();
        if (root && (mountHost === root ||
            (typeof mountHost.contains === 'function' && mountHost.contains(root)) ||
            (typeof root.contains === 'function' && root.contains(mountHost)))) {
          return false;
        }
      }
    }
    var target = resolveMountTarget();
    return !!target.container && target.container !== mountHost;
  }

  function flowNodeKey(node) {
    if (!node || typeof node.getAttribute !== 'function') return '';
    return (node.getAttribute('data-chat-node-key') || '') + ':' +
        (node.getAttribute('data-chat-turn') || '') + ':' +
        (node.getAttribute('data-chat-flow-kind') || '');
  }

  function starSignature() {
    if (!starredTurns.size) return '';
    return normalizeStarredTurns(Array.from(starredTurns)).join(',');
  }

  function buildRefreshState(root, projSig, flowNodes, scroller) {
    var storeVersion = store && typeof store.version === 'function' ? store.version() : null;
    if (storeVersion == null) return null;
    var count = flowNodes ? flowNodes.length : 0;
    var lastNode = count > 0 ? flowNodes[count - 1] : null;
    var lastChildren = lastNode ?
        (lastNode.childNodes && lastNode.childNodes.length ? lastNode.childNodes : lastNode.children) :
        null;
    var lastChildCount = lastChildren ? lastChildren.length : 0;
    var lastChildRef = lastChildCount > 0 ? lastChildren[lastChildCount - 1] : null;
    return {
      root: root,
      projSig: projSig,
      storeVersion: storeVersion,
      flowCount: count,
      firstKey: count > 0 ? flowNodeKey(flowNodes[0]) : '',
      lastKey: lastNode ? flowNodeKey(lastNode) : '',
      lastChildCount: lastChildCount,
      lastChildRef: lastChildRef,
      collapseThreshold: currentOutlineCollapseThreshold(),
      responseLimit: currentOutlineResponseLimit(),
      starSig: starSignature(),
      onlyAnnotated: onlyAnnotated,
      // Sidebar/dock toggles and composer growth resize the scrollport without
      // ever firing window.resize, so the steady-state cache must fold the
      // geometry in or the rail keeps stale metrics.
      geometry: scroller ? Math.round(Number(scroller.clientHeight) || 0) + ':' +
          Math.round(Number(scroller.clientWidth) || 0) + ':' +
          Math.round(Number(scroller.scrollHeight) || 0) : ''
    };
  }

  function sameRefreshState(prev, next) {
    if (!prev || !next) return false;
    return prev.root === next.root &&
        prev.projSig === next.projSig &&
        prev.storeVersion === next.storeVersion &&
        prev.flowCount === next.flowCount &&
        prev.firstKey === next.firstKey &&
        prev.lastKey === next.lastKey &&
        prev.lastChildCount === next.lastChildCount &&
        prev.lastChildRef === next.lastChildRef &&
        prev.collapseThreshold === next.collapseThreshold &&
        prev.responseLimit === next.responseLimit &&
        prev.starSig === next.starSig &&
        prev.onlyAnnotated === next.onlyAnnotated &&
        prev.geometry === next.geometry;
  }

  function refresh(options) {
    loadSettingOnce();
    applyOfficialHide();
    ensureOutlineSubscription();
    ensureStarredLoaded();
    var force = !!(options && options.force === true);
    var root = currentRoot();
    var scroller = scrollContainer();
    var entries = outlineEntries();
    var projSig = projectionSignature(entries);
    var flowNodes = root && typeof root.querySelectorAll === 'function' ?
        root.querySelectorAll(OUTLINE_FLOW_SELECTOR) : null;
    var nextState = buildRefreshState(root, projSig, flowNodes, scroller);
    var railLive = !!(railEl && railEl.parentNode && railEl.style.display !== 'none' &&
        (!document || typeof document.contains !== 'function' || document.contains(railEl)));
    if (!force && !pendingJump && railLive && root && cache.turns.length > 0 &&
        sameRefreshState(lastRefreshState, nextState)) {
      positionRail();
      return;
    }
    projectionSignatureAtRefresh = projSig;
    var domTurns = collectTurns(root, scroller, flowNodes);
    var rawTurns = mergeTurnSources(domTurns, entries);
    cache.rawTurns = rawTurns;
    cache.turns = mergeOutlineTurns(rawTurns);
    var items = store && typeof store.list === 'function' ? store.list() : [];
    cache.allTree = buildOutlineTree(cache.turns, items, {});
    cache.metrics = measureMetrics(scroller);
    cache.ticks = computeRailTicks(cache.turns, items, cache.metrics);
    ensureRail();
    if (!railEl) {
      lastRefreshState = null;
      return;
    }
    if (!root || !cache.turns.length) {
      hideRail();
      pinned = false;
      updatePinState();
      hidePreview();
      ladderSignature = null;
      treeSignature = null;
      lastRefreshState = null;
      clearElement(ticksEl);
      clearElement(treeEl);
    headingFollow = {id: null, height: 0};
      return;
    }
    updateFilterState();
    renderTicks();
    renderTree();
    var positioned = positionRail();
    preserveNavLanding();
    lastRefreshState = positioned ? nextState : null;
    if (pendingJump && pendingJump.epoch === sessionEpoch && pendingJump.token === loadToken) {
      var landed = turnElement(pendingJump.turn);
      if (landed) {
        var landedTurn = pendingJump.turn;
        pendingJump = null;
        lifetime.cancel(OUTLINE_LOAD_KEY);
        setBusy(null);
        acceptNavigation(landedTurn);
        scrollToTurnElement(landed);
      }
    }
  }

  // Low-cost repair pass driven by the session tick and by host mutations that
  // mount the official navigation after a switch. The three cheap steps are
  // always re-asserted (each is a no-op once settled), and the expensive
  // rebuild only runs when the rail is missing/hidden/detached, when the first
  // empty pass has since gained turns or DOM rows, when the mount target moved,
  // or when the turnOutline projection grew. In a settled session this is a
  // handful of attribute and query checks with no DOM writes.
  function sync() {
    loadSettingOnce();
    applyOfficialHide();
    ensureOutlineSubscription();
    var entries = outlineEntries();
    var stale = false;
    if (!railEl || !railEl.parentNode) {
      stale = true;
    } else if (railEl.style.display === 'none') {
      stale = true;
    } else if (document && typeof document.contains === 'function' && !document.contains(railEl)) {
      stale = true;
    } else if (!cache.turns.length && (entries.length > 0 || domHasTurnRows())) {
      stale = true;
    } else if (mountIsStale()) {
      stale = true;
    } else if (projectionSignature(entries) !== projectionSignatureAtRefresh) {
      stale = true;
    }
    if (stale) refresh({force: true});
  }

  function syncScroll() {
    if (!railEl || railEl.style.display === 'none') return;
    var scroller = scrollContainer();
    if (!scroller) return;
    preserveNavLanding();
    // During an explicit turn jump's settle grace window, keep the clicked
    // turn active so intermediate scroll ticks do not snap it back.
    if (!navLockActive && navActiveTurn != null) navActiveTurn = null;
    var items = store && typeof store.list === 'function' ? store.list() : [];
    cache.metrics = measureMetrics(scroller);
    cache.ticks = computeRailTicks(cache.turns, items, cache.metrics);
    applyActiveTurn();
    updateActiveHeading();
    positionRail();
  }

  function onScroll(event) {
    if (event && event.target && railEl && typeof railEl.contains === 'function' &&
        railEl.contains(event.target)) return;
    lifetime.cancel(OUTLINE_SCROLL_KEY);
    lifetime.later(syncScroll, 60, OUTLINE_SCROLL_KEY);
  }

  function onResize() {
    scheduleRefresh(150, true);
  }

  function start() {
    if (started) return;
    started = true;
    if (!document || !document.body) return;
    loadSettingOnce();
    ensureRail();
    if (!railEl) return;
    if (typeof document.addEventListener === 'function') {
      unlisten.push(lifetime.listen(document, 'scroll', onScroll, true));
      unlisten.push(lifetime.listen(document, 'wheel', onReaderScrollIntent, {passive: true, capture: true}));
      unlisten.push(lifetime.listen(document, 'touchstart', onReaderScrollIntent, {passive: true, capture: true}));
      unlisten.push(lifetime.listen(document, 'keydown', onReaderKeyIntent, true));
    }
    if (window && typeof window.addEventListener === 'function') {
      unlisten.push(lifetime.listen(window, 'resize', onResize, false));
      unlisten.push(lifetime.listen(window, 'mouseup', onCardPointerUp, true));
      unlisten.push(lifetime.listen(window, 'pointercancel', onCardPointerUp, true));
      unlisten.push(lifetime.listen(window, 'blur', onCardPointerUp, false));
    }
    if (store && typeof store.subscribe === 'function')
      unlisten.push(lifetime.add(store.subscribe(function() {
        scheduleRefresh(120);
      })));
    if (typeof subscribePluginSettings === 'function')
      unlisten.push(lifetime.add(subscribePluginSettings(function() {
        refresh({force: true});
      })));
    refresh({force: true});
  }

  function resetSession() {
    sessionEpoch += 1;
    loadToken += 1;
    busyTurn = null;
    pendingJump = null;
    lastRefreshState = null;
    clearNavLock(true);
    lifetime.cancel(OUTLINE_LOAD_KEY);
    lifetime.cancel(OUTLINE_FLASH_KEY);
    releaseOutlineSubscription();
    lifetime.cancel(OUTLINE_CLOSE_KEY);
    lifetime.cancel(OUTLINE_DEFERRED_TREE_KEY);
    lifetime.cancel(OUTLINE_REFRESH_KEY);
    lifetime.cancel(OUTLINE_SCROLL_KEY);
    cardPointerDown = false;
    railPointerInside = false;
    railFollow = {placed: false, activeTurn: null, count: 0, height: 0};
    headingFollow = {id: null, height: 0};
    deferredTreeRefresh = false;
    pinned = false;
    onlyAnnotated = false;
    hidePreview();
    cache = {turns: [], rawTurns: [], allTree: null, ticks: null, metrics: null};
    projectionSignatureAtRefresh = '';
    // Stars belong to the session that was just left: drop both the list and
    // the loaded marker so the next refresh reads the new session's own key.
    starredTurns = new Set();
    starredLoadedSession = null;
    clearHiddenRail();
    updatePinState();
    updateFilterState();
    ladderSignature = null;
    treeSignature = null;
    clearElement(ticksEl);
    clearElement(treeEl);
    headingFollow = {id: null, height: 0};
    hideRail();
    if (railEl && railEl.parentNode && (!document || railEl.parentNode !== document.body)) {
      railEl.parentNode.removeChild(railEl);
      mountHost = null;
    }
  }

  function dispose() {
    resetSession();
    lifetime.cancel(OUTLINE_POINTER_GUARD_KEY);
    for (var i = 0; i < unlisten.length; i++) {
      try {
        unlisten[i]();
      } catch (_) {
      }
    }
    unlisten = [];
    if (railEl && railEl.parentNode) railEl.parentNode.removeChild(railEl);
    railEl = null;
    mountHost = null;
    mountMode = 'fixed';
    ticksEl = null;
    cardEl = null;
    treeEl = null;
    summaryEl = null;
    turnNoEl = null;
    promptEl = null;
    officialEl = null;
    pinEl = null;
    starEl = null;
    filterOnlyEl = null;
    hiddenRailEl = null;
    started = false;
  }

  return {start: start, refresh: refresh, sync: sync, bindSession: bindSession,
    scheduleCloseHover: scheduleCloseHover, resetSession: resetSession, dispose: dispose,
    syncLocaleLabels: syncLocaleLabels};
}
