// ============================== §0 pure helpers ==============================
var STYLE_ID = 'dsh-annotate-style';
var STORE_PREFIX = 'dsh-annotate/v1/';
var FORK_CUT_KEY = 'dsh-annotate/v1/fork-cuts';
var OWN_CLASS = 'dshAnnoOwn';
var TOKEN_SHORTCUT_RE = /!(?:F?\d+)-(\d+)!/;
var ROW_SELECTOR = '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
    '[data-chat-flow-kind="assistant-step"][data-chat-node-key]';
// A durable user message is either a normal transcript row ("user") or a
// steering row ("steering", sent while a turn is still running). Both carry a
// `data-chat-node-key` and are readable through the chat snapshot.
var USER_ROW_SELECTOR =
    '[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"]';
// Send-receipt text lives in durable rows plus the local echoes the host mounts
// before the durable node exists. Echoes have no `data-chat-flow-kind`, so they
// need their own selectors for detectSent()'s DOM fallback.
var USER_TEXT_SELECTOR = USER_ROW_SELECTOR +
    ',[data-submission-echo],[data-pending-steering]';
var PLUGIN_VERSION = '0.18.2';
var HISTORY_ID = 'dsh-annotate/history';
var HISTORY_KIND = 'dsh-annotate-history';

function isStreamingRow(row) {
  return row.hasAttribute('data-streaming') || row.querySelector('[data-streaming]') !== null;
}

function normalizeText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function truncate(value, limit) {
  var text = String(value == null ? '' : value);
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit - 1)) + '…';
}

function findAll(text, quote) {
  var hits = [];
  if (!quote) return hits;
  var from = 0;
  while (from <= text.length) {
    var at = text.indexOf(quote, from);
    if (at < 0) break;
    hits.push(at);
    from = at + Math.max(1, quote.length);
  }
  return hits;
}

function isNote(item) {
  return !!item && (item.type === 'note' || /^N\d+-\d+$/.test(item.id || ''));
}
function isQuestion(item) {
  return !!item && !isNote(item);
}
function isUserRowKind(kind) {
  return kind === 'user' || kind === 'steering';
}

// Public chat nodes carry `location.turn` as a TurnLocation object; fixtures
// and older hosts may carry the number directly. Normalize both to a number.
function userNodeTurn(node) {
  var turn = node && node.location && node.location.turn;
  if (typeof turn === 'number') return turn;
  return turn && typeof turn.turn === 'number' ? turn.turn : 0;
}

// Cheap structural digest for render-signature comparisons. Kept in the pure
// layer because both the decoration stamp and the sent-bubble plan use it.
function textDigest(value) {
  var text = String(value == null ? '' : value);
  var hash = 5381;
  for (var i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return text.length + ':' + hash;
}

// ========================= formula clips: pure ==========================
// A formula clip mirrors the annotation tag shape with an `F` prefix:
// F<turn>-<index> (turn/index >= 1), referenced as !F2-1!. Only display
// formulas written by the assistant are numbered; user messages and reasoning
// blocks never reach this layer.
var FORMULA_ID_RE = /^F[0-9]+-[0-9]+$/;
var FORMULA_TEX_LIMIT = 4000;
var FORMULA_LEAD_LIMIT = 360;
var FORMULA_FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
var HOVER_CONTEXT_LIMIT_KEY = 'dsh-annotate/v1/hover-context-limit';
var HOVER_CONTEXT_PRESETS = [80, 180, 360];
var HOVER_CONTEXT_DEFAULT = 180;
var HOVER_CONTEXT_MIN = 40;
var HOVER_CONTEXT_MAX = 600;

var PLUGIN_SETTINGS_KEY = 'dsh-annotate/v1/settings';
// `unit` holds an i18n key (see src/i18n.js), not display text: the settings page
// renders it through `t()` so a locale switch relabels the control in place.
var PLUGIN_SETTINGS_SPEC = {
  hoverDelayMs: {type: 'int', defaultValue: 350, min: 0, max: 1500, step: 50, unit: 'unit.ms'},
  hoverContextLimit: {type: 'int', defaultValue: 180, min: 40, max: 600, step: 20, unit: 'unit.chars'},
  enableFormulaHover: {type: 'bool', defaultValue: true},
  outlineCollapseThreshold: {type: 'int', defaultValue: 12, min: 1, max: 50, step: 1, unit: 'unit.items'},
  enableOutlineHover: {type: 'bool', defaultValue: true},
  outlineResponseLimit: {type: 'int', defaultValue: 120, min: 40, max: 400, step: 20, unit: 'unit.chars'},
  pickerFormulaLimit: {type: 'int', defaultValue: 20, min: 5, max: 60, step: 5, unit: 'unit.items'},
  readerMaxWidth: {type: 'int', defaultValue: 640, min: 360, max: 1000, step: 20, unit: 'unit.px'},
  readerMaxHeightVh: {type: 'int', defaultValue: 30, min: 15, max: 70, step: 5, unit: 'unit.vh'}
};
var PLUGIN_SETTINGS_DEFAULTS = {
  hoverDelayMs: 350,
  hoverContextLimit: 180,
  enableFormulaHover: true,
  outlineCollapseThreshold: 12,
  enableOutlineHover: true,
  outlineResponseLimit: 120,
  pickerFormulaLimit: 20,
  readerMaxWidth: 640,
  readerMaxHeightVh: 30
};
var pluginSettingsListeners = new Set();

function resolveSettingsStorage(storage) {
  if (storage && typeof storage.getItem === 'function') return storage;
  if (!storage && typeof localStorage !== 'undefined') return localStorage;
  return null;
}

function readLegacyHoverContextLimit(ref) {
  if (!ref || typeof ref.getItem !== 'function') return null;
  try {
    var raw = ref.getItem(HOVER_CONTEXT_LIMIT_KEY);
    if (raw == null || raw === '') return null;
    var parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed >= HOVER_CONTEXT_MIN && parsed <= HOVER_CONTEXT_MAX)
      return parsed;
  } catch (_) {
  }
  return null;
}

function notifyPluginSettings(settings) {
  var snapshot = Object.assign({}, settings);
  var list = Array.from(pluginSettingsListeners);
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](snapshot);
    } catch (_) {
    }
  }
}

/** @param {any} raw @returns {Record<string, any>} */
function normalizePluginSettings(raw) {
  var out = Object.assign({}, PLUGIN_SETTINGS_DEFAULTS);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  var keys = Object.keys(PLUGIN_SETTINGS_SPEC);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    var val = raw[key];
    if (val === undefined) continue;
    var spec = PLUGIN_SETTINGS_SPEC[key];
    if (spec.type === 'bool') {
      if (typeof val === 'boolean') out[key] = val;
    } else if (spec.type === 'int') {
      if (typeof val === 'boolean' || val === null || val === '') continue;
      var parsed = Number(val);
      if (isFinite(parsed))
        out[key] = Math.max(spec.min, Math.min(spec.max, Math.round(parsed)));
    }
  }
  return out;
}

/** @param {any} [storage] @returns {Record<string, any>} */
function readPluginSettings(storage) {
  var ref = resolveSettingsStorage(storage);
  if (!ref) return normalizePluginSettings(null);
  var parsed = null;
  try {
    var raw = ref.getItem(PLUGIN_SETTINGS_KEY);
    if (raw) {
      var obj = JSON.parse(raw);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj;
    }
  } catch (_) {
  }
  var normalized = normalizePluginSettings(parsed);
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, 'hoverContextLimit')) {
    var legacy = readLegacyHoverContextLimit(ref);
    if (legacy !== null) normalized.hoverContextLimit = legacy;
  }
  return normalized;
}

/** @param {string} key @param {any} [storage] @returns {any} */
function getPluginSetting(key, storage) {
  var settings = readPluginSettings(storage);
  return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined;
}

/** @param {Record<string, any>} patch @param {any} [storage] @returns {Record<string, any>} */
function updatePluginSettings(patch, storage) {
  var current = readPluginSettings(storage);
  var merged = Object.assign({}, current);
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    var keys = Object.keys(patch);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (Object.prototype.hasOwnProperty.call(PLUGIN_SETTINGS_SPEC, key))
        merged[key] = patch[key];
    }
  }
  var next = normalizePluginSettings(merged);
  var ref = resolveSettingsStorage(storage);
  if (ref && typeof ref.setItem === 'function') {
    try {
      ref.setItem(PLUGIN_SETTINGS_KEY, JSON.stringify(next));
      ref.setItem(HOVER_CONTEXT_LIMIT_KEY, String(next.hoverContextLimit));
    } catch (_) {
    }
  }
  notifyPluginSettings(next);
  return next;
}

/** @param {any} [storage] @returns {Record<string, any>} */
function resetPluginSettings(storage) {
  var next = normalizePluginSettings(null);
  var ref = resolveSettingsStorage(storage);
  if (ref && typeof ref.setItem === 'function') {
    try {
      ref.setItem(PLUGIN_SETTINGS_KEY, JSON.stringify(next));
      ref.setItem(HOVER_CONTEXT_LIMIT_KEY, String(next.hoverContextLimit));
    } catch (_) {
    }
  }
  notifyPluginSettings(next);
  return next;
}

/** @param {(settings: Record<string, any>) => void} listener @returns {() => void} */
function subscribePluginSettings(listener) {
  if (typeof listener !== 'function') return function() {};
  pluginSettingsListeners.add(listener);
  return function() {
    pluginSettingsListeners.delete(listener);
  };
}

/** @param {any} [storage] @returns {number} */
function readHoverContextLimit(storage) {
  return readPluginSettings(storage).hoverContextLimit;
}

/** @param {number|string} limit @param {any} [storage] @returns {number} */
function writeHoverContextLimit(limit, storage) {
  var parsed = typeof limit === 'boolean' || limit === null || limit === '' ? NaN : Number(limit);
  var clamped = isFinite(parsed) ?
      Math.max(HOVER_CONTEXT_MIN, Math.min(HOVER_CONTEXT_MAX, Math.round(parsed))) :
      HOVER_CONTEXT_DEFAULT;
  var next = updatePluginSettings({hoverContextLimit: clamped}, storage);
  return next.hoverContextLimit;
}

/** @param {string} text @param {number} limit @returns {string} */
function truncateMathSafe(text, limit) {
  var str = normalizeText(text);
  if (!str) return '';
  var cap = Number(limit);
  if (!(cap > 0)) return '';
  if (str.length <= cap) return str;
  var cut = Math.max(0, Math.floor(cap) - 1);
  var re = /\$[^$\n]+\$|\\\([^\n]+?\\\)/g;
  var match;
  while ((match = re.exec(str)) !== null) {
    if (match.index >= cut) break;
    if (match.index < cut && cut < match.index + match[0].length) {
      cut = match.index;
      break;
    }
  }
  var prefix = str.slice(0, cut).replace(/\s+$/, '');
  return prefix ? prefix + '…' : '';
}

/** @param {unknown} id @returns {boolean} */
function isFormulaId(id) {
  if (typeof id !== 'string' || !FORMULA_ID_RE.test(id)) return false;
  var parts = id.slice(1).split('-');
  return parseInt(parts[0], 10) >= 1 && parseInt(parts[1], 10) >= 1;
}

// Inline code is opaque: `$$` / `\[` inside a backtick span is not a formula.
// The mask keeps the line length so every later index still points at the
// original text.
function maskInlineFormulaCode(line) {
  var text = String(line == null ? '' : line);
  var out = '', i = 0;
  while (i < text.length) {
    if (text.charAt(i) !== '`') {
      out += text.charAt(i);
      i += 1;
      continue;
    }
    var run = 0;
    while (text.charAt(i + run) === '`') run += 1;
    var marker = new Array(run + 1).join('`');
    var close = text.indexOf(marker, i + run);
    if (close < 0) {
      out += text.slice(i);
      break;
    }
    out += new Array(close + run - i + 1).join(' ');
    i = close + run;
  }
  return out;
}

function formulaEscapedAt(text, index) {
  var count = 0;
  for (var i = index - 1; i >= 0 && text.charAt(i) === '\\'; i--) count += 1;
  return count % 2 === 1;
}

function formulaIndexOfUnescaped(text, needle, from) {
  var at = String(text).indexOf(needle, from);
  while (at >= 0) {
    if (!formulaEscapedAt(text, at)) return at;
    at = String(text).indexOf(needle, at + needle.length);
  }
  return -1;
}

// Earliest unescaped display delimiter on one masked line: `$$` or `\[`.
function firstFormulaDelimiter(masked) {
  var dollar = formulaIndexOfUnescaped(masked, '$$', 0);
  var bracket = formulaIndexOfUnescaped(masked, '\\[', 0);
  if (dollar < 0 && bracket < 0) return null;
  if (bracket < 0 || (dollar >= 0 && dollar < bracket)) return {token: '$$', index: dollar};
  return {token: '\\[', index: bracket};
}

// Prefix prose before a same-line formula; earlier formulas on that line are
// not prose and must not become the next formula's lead.
function formulaLeadPrefix(line, index) {
  var prefix = String(line == null ? '' : line).slice(0, Math.max(0, index))
      .replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/\\\[[\s\S]*?\\\]/g, ' ');
  return formulaLeadSummary(prefix);
}

// Short human summary of the ordinary text line directly above a formula.
function formulaLeadSummary(line) {
  var math = [];
  var text = String(line == null ? '' : line).replace(/\$[^$\n]+\$|\\\([^\n]+?\\\)/g, function(segment) {
    var index = math.length;
    math.push(segment);
    return '\uE000M' + index + '\uE001';
  });
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
             .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
             .replace(/<[^>]*>/g, ' ')
             .replace(/^\s*(?:>+\s*)+/, '')
             .replace(/^\s*#{1,6}\s+/, '')
             .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
             .replace(/[*_~]+/g, '')
             .replace(/`+/g, '')
             .replace(/\uE000M(\d+)\uE001/g, function(_, idx) {
               return math[Number(idx)] || '';
             })
             .replace(/\s+/g, ' ')
             .trim();
  return truncateMathSafe(text, FORMULA_LEAD_LIMIT);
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
  var source = String(markdownText == null ? '' : markdownText).replace(/\r\n?/g, '\n');
  var lines = source.split('\n');
  var formulas = [];
  var lead = '';

  function rememberLead(line) {
    var summary = formulaLeadSummary(maskInlineFormulaCode(line));
    if (summary) lead = summary;
  }
  function pushFormula(rawTex) {
    var tex = String(rawTex == null ? '' : rawTex).trim();
    if (!tex) return;
    if (tex.length > FORMULA_TEX_LIMIT) tex = tex.slice(0, FORMULA_TEX_LIMIT);
    formulas.push({tex: tex, lead: lead});
  }

  var i = 0;
  while (i < lines.length) {
    var line = lines[i];
    var fence = FORMULA_FENCE_OPEN.exec(line);
    if (fence) {
      var marker = fence[1].charAt(0);
      var length = fence[1].length;
      var info = fence[2].trim().toLowerCase();
      var closePattern = new RegExp(
          '^ {0,3}' + (marker === '`' ? '`' : '~') + '{' + length + ',}\\s*$');
      var body = [], j = i + 1;
      while (j < lines.length && !closePattern.test(lines[j])) {
        body.push(lines[j]);
        j += 1;
      }
      if (info === 'math' || /^math\s/.test(info)) pushFormula(body.join('\n'));
      i = j + 1;
      continue;
    }
    var masked = maskInlineFormulaCode(line);
    var cursor = 0, blockConsumed = false, foundOnLine = false;
    while (cursor < masked.length) {
      var next = firstFormulaDelimiter(masked.slice(cursor));
      if (!next) break;
      var index = cursor + next.index;
      var after = index + next.token.length;
      var isBracket = next.token !== '$$';
      var closer = isBracket ? '\\]' : '$$';
      var close = formulaIndexOfUnescaped(masked, closer, after);
      if (close >= 0) {
        var prefix = formulaLeadPrefix(line, index);
        if (prefix) lead = prefix;
        pushFormula(line.slice(after, close));
        foundOnLine = true;
        cursor = close + next.token.length;
        continue;
      }
      // `\[` is a flow construct: it only opens a block at the start of the
      // line. Prose before it can only use the same-line `\[...\]` form.
      if (isBracket && line.slice(0, index).trim()) {
        cursor = after;
        continue;
      }
      // A lone opener starts a multi-line block, but only an independent `$$`
      // line is a real flow opener; a `$$` with prose on either side is a bare
      // delimiter in prose and must not swallow the following paragraphs.
      var standalone = !isBracket && !line.slice(0, index).trim() &&
          !line.slice(after).trim();
      var parts = [line.slice(after)], end = i + 1, closedAt = -1, aborted = false;
      while (end < lines.length) {
        // Inline code is opaque: `$$` inside a code span never closes math.
        var scanned = maskInlineFormulaCode(lines[end]);
        if (!standalone && (!lines[end].trim() || FORMULA_FENCE_OPEN.test(lines[end]))) {
          aborted = true;
          break;
        }
        var at = formulaIndexOfUnescaped(scanned, closer, 0);
        if (at >= 0) {
          parts.push(lines[end].slice(0, at));
          closedAt = end;
          break;
        }
        parts.push(lines[end]);
        end += 1;
      }
      if (aborted) {
        // The opener was bare prose punctuation, not math: resume scanning this
        // line (and, later, the following lines) instead of consuming to EOF.
        cursor = after;
        continue;
      }
      var prefixBlock = formulaLeadPrefix(line, index);
      if (prefixBlock) lead = prefixBlock;
      if (closedAt >= 0) {
        pushFormula(parts.join('\n'));
        foundOnLine = true;
        i = closedAt;
      } else {
        i = lines.length - 1;
      }
      blockConsumed = true;
      break;
    }
    if (!blockConsumed && !foundOnLine) rememberLead(line);
    i += 1;
  }
  return formulas;
}

// The single source of truth for the text a question contributes to a sent
// message. Both the send codec and extractSentComment() use this row shape.
//
// Single-line quote (the quote has no newline):
//   !3-1! “quote”（历史批注：!2-1!）\n
// Multi-line quote (TeX/code blocks; the quote itself contains newlines):
//   !3-1! （历史批注：!2-1!）\n\n<quote>\n\n
//
// The returned text always ends with a newline so the comment the user types in
// the composer starts on the next line; extractSentComment() reads from there.
function annotationRowText(item) {
  if (!isQuestion(item)) return '';
  var quote = String(item.anchor && item.anchor.quote || '');
  var history = item.previousTags && item.previousTags.length ?
      '（历史批注：' +
          item.previousTags
              .map(function(id) {
                return '!' + id + '!';
              })
              .join('、') +
          '）' :
      '';
  if (quote.indexOf('\n') >= 0)
    return '!' + item.id + '!' + (history ? ' ' + history : '') + '\n\n' + quote + '\n\n';
  return '!' + item.id + '! “' + quote + '”' + history + '\n';
}

// The host `serializeDraftPrompt()` trims the whole message's leading and
// trailing whitespace. A row that ends the message therefore loses its canonical
// trailing newline(s), so matching must also try the newline-free form. This is
// still a byte-exact row match, not the regex fallback.
function annotationRowExact(item) {
  return annotationRowText(item).replace(/\n+$/, '');
}

function byCreation(a, b) {
  return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) ||
      (Number(a.c) || 0) - (Number(b.c) || 0) ||
      (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
}

function escapeRegExp(value) {
  return String(value == null ? '' : value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whitespace-insensitive pattern: a sent message may normalize the quote's
// newlines/indentation, so the tolerant fallback still needs to find its end.
function whitespacePattern(value) {
  var parts = String(value == null ? '' : value).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  return parts
      .map(function(part) {
        return escapeRegExp(part);
      })
      .join('\\s+');
}

// Keep the legacy hard-break offsets, but only look for a blank paragraph
// boundary after the comment starts: leading blank lines are row padding.
function annotationCommentBoundary(tail) {
  var hardBreak = tail.search(/ {2,}(?=\n|$)/);
  var lead = /^\s*/.exec(tail)[0].length;
  var blankLine = tail.slice(lead).search(/\r?\n[ \t]*\r?\n/);
  return Math.min(hardBreak < 0 ? tail.length : hardBreak,
      blankLine < 0 ? tail.length : lead + blankLine);
}

// After a located row, stop at a hard break, a blank line, the next
// !n-m! reference, or EOF. The terminator isn't part of the comment.
function commentAfter(messageText, from) {
  var tail = String(messageText == null ? '' : messageText).slice(from);
  var end = annotationCommentBoundary(tail);
  var nextRow = tail.search(/!\d+-\d+!/);
  if (nextRow >= 0) end = Math.min(end, nextRow);
  return tail.slice(0, end).trim();
}

// The draft uses bare clipboard tokens, not serialized quote rows. Only
// references resolved by itemFor bind text or start the next draft scope.
// Unknown tokens in a draft remain literal text.
function parseDraftScopes(draft, itemFor) {
  var text = String(draft == null ? '' : draft);
  var re = /!(N?\d+-\d+)!/g, match, from = 0;
  var result = {entries: [], trailingText: ''};
  if (typeof itemFor !== 'function') return result;
  function finish(to, last) {
    var entry = result.entries[result.entries.length - 1];
    if (!entry) return;
    var tail = text.slice(from, to);
    var end = annotationCommentBoundary(tail);
    entry.comment = tail.slice(0, end).trim();
    if (last) result.trailingText = tail.slice(end).trim();
  }
  while ((match = re.exec(text)) !== null) {
    var id = match[1], item = itemFor(id, match.index, re.lastIndex);
    if (!item) continue;
    finish(match.index, false);
    result.entries.push({id: id, type: isNote(item) || id.charAt(0) === 'N' ? 'note' : 'question',
      comment: ''});
    from = re.lastIndex;
  }
  finish(text.length, true);
  return result;
}

// Clipboard projections may contain reference-looking text inside foreign
// atomic nodes. Keep our own chips and plain tokens, not those inner mentions.
function composerDraftScopes(draft, itemFor, units) {
  return parseDraftScopes(draft, function(id, start, end) {
    if (units.some(function(unit) {
      return unit.offset < end && unit.offset + unit.length > start &&
          !(unit.source === 'annotate' && unit.ref === id &&
            unit.offset === start && unit.offset + unit.length === end);
    })) return null;
    return itemFor(id);
  });
}

// Run `scan` synchronously so inserted tokens become chips inside the event
// stack when Lexical commits immediately, then keep `schedule` for async commits.
function scheduleComposerUxScan(composer) {
  if (!composer) return;
  if (typeof composer.scan === 'function') composer.scan();
  var schedule = composer.scheduleChipScan || composer.schedule;
  if (typeof schedule === 'function') schedule.call(composer);
}

// Tolerant fallback when the row was not emitted byte-identically: locate the
// !id! token, then the quote with whitespace normalization, then skip the
// row's closing quote/history markers. Returns the comment start or -1.
function locateLooseRow(messageText, item) {
  var token = '!' + item.id + '!';
  var at = messageText.indexOf(token);
  if (at < 0) return -1;
  var pattern = whitespacePattern(item.anchor && item.anchor.quote);
  if (!pattern) return -1;
  var from = at + token.length;
  var scope = messageText.slice(from, from + 4000);
  // Anchor the row at this token: an ordinary mention must not reach a later
  // row of the same id and swallow the text in between.
  var lead = /^\s*/.exec(scope)[0];
  var body = scope.slice(lead.length);
  // A multi-line row may carry its history marker between the token and the
  // quote; it still belongs to this token, so skip it before anchoring.
  var history = /^（历史批注：[^）]{0,200}）\s*/.exec(body);
  if (history) body = body.slice(history[0].length);
  var quoteLead = /^“?\s*/.exec(body)[0];
  body = body.slice(quoteLead.length);
  var match = new RegExp('^' + pattern).exec(body);
  if (!match) return -1;
  var cursor = from + scope.length - body.length + match[0].length;
  function skipSpace() {
    while (cursor < messageText.length && /\s/.test(messageText[cursor])) cursor += 1;
  }
  skipSpace();
  if (messageText[cursor] === '”') cursor += 1;
  skipSpace();
  if (messageText[cursor] === '（') {
    var close = messageText.indexOf('）', cursor);
    if (close > cursor && close - cursor < 200) cursor = close + 1;
  }
  skipSpace();
  return cursor;
}

// Extract the comment typed after a question's annotation row in a sent user
// message. Returns '' for notes and for messages where the row is absent.
function extractSentComment(messageText, item) {
  if (!isQuestion(item)) return '';
  var text = String(messageText == null ? '' : messageText);
  if (!text) return '';
  var row = annotationRowText(item);
  if (!row) return '';
  var at = text.indexOf(row);
  var length = row.length;
  if (at < 0) {
    // The row ended the message: the host trimmed its trailing newline(s).
    row = annotationRowExact(item);
    at = row ? text.indexOf(row) : -1;
    length = row.length;
  }
  if (at >= 0) return commentAfter(text, at + length);
  var loose = locateLooseRow(text, item);
  return loose < 0 ? '' : commentAfter(text, loose);
}

// Map every question whose comment could be located to that comment. Notes and
// questions without a comment are omitted, so callers can test by truthiness.
function parseSentComments(messageText, items) {
  var out = {};
  (items || []).forEach(function(item) {
    if (!isQuestion(item)) return;
    var comment = extractSentComment(messageText, item);
    if (comment) out[item.id] = comment;
  });
  return out;
}

function allocateTag(items, turn, type, counters) {
  var note = type === 'note';
  var key = (note ? 'N' : 'Q') + turn;
  var used = counters && counters[key] || 0;
  for (var i = 0; i < items.length; i++) {
    if (isNote(items[i]) === note && items[i].turn === turn && items[i].c > used) used = items[i].c;
  }
  return {turn: turn, c: used + 1, id: (note ? 'N' : '') + turn + '-' + (used + 1)};
}

function locationText(anchor) {
  var a = anchor || {};
  var parts = [];
  if (a.sourceTurn) parts.push(t('core.turnLocation', {turn: a.sourceTurn}));
  if (a.role === 'user')
    parts.push(t('core.roleUser'));
  else
    parts.push(t('core.roleAssistant'));
  if (a.heading) parts.push(t('core.heading', {heading: truncate(a.heading, 24)}));
  if (a.blockIndex) parts.push(t('core.bodyBlock', {index: a.blockIndex}));
  return parts.join(' · ');
}

function isValidItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.id !== 'string' || !/^N?\d+-\d+$/.test(item.id)) return false;
  if (!Number.isSafeInteger(item.turn) || item.turn < 1 || !Number.isSafeInteger(item.c) ||
      item.c < 1)
    return false;
  if (item.type && item.type !== 'note' && item.type !== 'question') return false;
  if (item.type === 'note' && !/^N\d+-\d+$/.test(item.id)) return false;
  if (!item.anchor || typeof item.anchor !== 'object') return false;
  if (typeof item.anchor.quote !== 'string' || !item.anchor.quote) return false;
  return true;
}

// A send turn is only meaningful as a 1-based user-turn number. Records written
// before `sentTurn` existed (and corrupt values) fail this test, so callers fall
// back to the legacy `turn`-based rules instead of trusting a bogus number.
function isValidSentTurn(value) {
  return Number.isSafeInteger(value) && value > 0;
}
// Host TokenSpan offsets count each reference, quote, or command as one
// unit. Rebuild that text from the clipboard projection without touching DOM.
function draftDetectText(draft, units) {
  if (!units) return null;
  var cursor = 0, parts = [];
  units.slice().sort(function(a, b) { return a.offset - b.offset; }).some(function(unit) {
    var end = unit.offset + unit.length;
    if (!Number.isSafeInteger(unit.offset) || !Number.isSafeInteger(unit.length) ||
        unit.offset < cursor || unit.length < 1 || end > draft.length) {
      cursor = -1;
      return true;
    }
    parts.push(draft.slice(cursor, unit.offset), '\uFFFC');
    cursor = end;
    return false;
  });
  if (cursor < 0) return null;
  parts.push(draft.slice(cursor));
  return parts.join('');
}

function draftEndSpan(snapshot) {
  var end = String(snapshot.draft || '').length;
  (snapshot.occurrences || []).forEach(function(occurrence) {
    end -= occurrence.length - 1;
  });
  return {start: end, end: end, draftRev: snapshot.draftRev};
}

// Plain text of one user/steering node. The host's MessageItem joins text
// blocks with '' (not '\n'); mirroring that keeps the row/comment offsets exact.
function userNodeTextOf(node) {
  if (!node || !isUserRowKind(node.kind) || !node.data) return '';
  var blocks = Array.isArray(node.data.content) ?
      node.data.content :
      (Array.isArray(node.data.blocks) ? node.data.blocks : []);
  var parts = [];
  for (var i = 0; i < blocks.length; i++) {
    var block = blocks[i];
    if (block && (block.type === 'text' || block.kind === 'text') &&
        typeof block.text === 'string')
      parts.push(block.text);
  }
  return parts.join('');
}

// Markdown source of one assistant row's text blocks. The host stores an
// assistant message as `{kind: 'text', text}` blocks (a user node uses
// `type`/`kind` with `content`); both shapes are read, and every non-text block
// (reasoning, tool call, image) is skipped because the projection never numbers
// a formula inside one.
function assistantNodeTextOf(node) {
  if (!node || !node.data) return '';
  var blocks = Array.isArray(node.data.blocks) ?
      node.data.blocks :
      (Array.isArray(node.data.content) ? node.data.content : []);
  var parts = [];
  for (var i = 0; i < blocks.length; i++) {
    var block = blocks[i];
    if (!block || typeof block.text !== 'string') continue;
    var kind = block.kind === undefined ? block.type : block.kind;
    if (kind !== 'text') continue;
    parts.push(block.text);
  }
  return parts.join('');
}

// One node from the public snapshot, tolerating a Map or a plain object.
function chatSnapshotNode(snapshot, key) {
  if (!snapshot || !snapshot.nodes || !key) return null;
  var nodes = snapshot.nodes;
  if (typeof nodes.get === 'function') return nodes.get(key) || null;
  return Object.prototype.hasOwnProperty.call(nodes, key) ? nodes[key] : null;
}

// Only user/steering nodes in the current bound snapshot qualify as sent
// questions. Steering messages are ordinary user prompts sent during a running
// turn; they carry the same reference rows and must be detected the same way.
function userQuestionEntries(snapshot, id) {
  if (!snapshot || !snapshot.nodes || !Array.isArray(snapshot.order)) return [];
  return snapshot.order
      .map(function(key) {
        var node = chatSnapshotNode(snapshot, key);
        if (!node || !isUserRowKind(node.kind)) return null;
        var text = userNodeTextOf(node);
        if (!text.includes('!' + id + '!')) return null;
        return {key: key, text: text, turn: userNodeTurn(node)};
      })
      .filter(Boolean);
}

// Raw text of one user node in the public chat snapshot. The plugin decorates
// the user bubble's DOM (`!n-m!` becomes a span), so the rendered DOM is not
// reversible: the sent message must always be read from here. Tolerates a Map or
// a plain object for `nodes`, a missing node and both content shapes.
function userNodeText(snapshot, key) {
  return userNodeTextOf(chatSnapshotNode(snapshot, key));
}

// ==================== formula clips: DOM registry helpers ====================
// Display formulas that live inside reasoning, tool output, plugin quote cards
// or plugin overlays are never clipped: they are not the answer's prose. The
// step-process wrapper itself must NOT exclude anything: in the folded
// "final answer only" layout an assistant step's reply can sit inside it, and
// the host projection numbers every assistant/message text block. Excluding the
// wrapper would drop those formulas from the client count and shift every later
// id of the turn. Reasoning and tool rows nested in the same fold stay excluded.
var FORMULA_EXCLUDE_SELECTOR =
    '[data-variant="think"],[data-chat-group-part="reasoning"],[data-chat-flow-kind="tool"],' +
    '.dshAnnoQuoteBlock,.dshAnnoTip,.dshAnnoReader';

/** @param {Element|null|undefined} element @returns {string} */
function formulaSourceTex(element) {
  if (!element || typeof element.querySelector !== 'function') return '';
  var source = element.querySelector('annotation[encoding="application/x-tex"]');
  var tex = source && source.textContent ? String(source.textContent).trim() : '';
  return tex.length > FORMULA_TEX_LIMIT ? tex.slice(0, FORMULA_TEX_LIMIT) : tex;
}

// The 1-based turn a rendered transcript row belongs to. Escalating to the
// closest `[data-chat-turn]` holder covers rows that do not carry it directly.
function rowTurnOf(row) {
  if (!row || typeof row.getAttribute !== 'function') return 0;
  var direct = Number(row.getAttribute('data-chat-turn'));
  if (Number.isSafeInteger(direct) && direct > 0) return direct;
  var holder = typeof row.closest === 'function' ? row.closest('[data-chat-turn]') : null;
  if (!holder) return 0;
  var inherited = Number(holder.getAttribute('data-chat-turn'));
  return Number.isSafeInteger(inherited) && inherited > 0 ? inherited : 0;
}

/** @param {Element|null|undefined} row @returns {number} */
function formulaRowTurn(row) {
  return rowTurnOf(row);
}

// The valid `.katex-display` blocks of one assistant row, in document order.
function collectRowFormulaElements(row) {
  if (!row || typeof row.querySelectorAll !== 'function') return [];
  var elements = row.querySelectorAll('.katex-display');
  var out = [];
  for (var i = 0; i < elements.length; i++) {
    var element = elements[i];
    if (typeof element.closest === 'function' && element.closest(FORMULA_EXCLUDE_SELECTOR))
      continue;
    var tex = formulaSourceTex(element);
    if (!tex) continue;
    out.push({element: element, tex: tex});
  }
  return out;
}

/**
 * Number the settled assistant rows' display formulas per turn, in document
 * order. `isStreaming` defaults to the shared row test; `messageSeqOf` resolves
 * the `assistant/message` event seq of a row key so the merge can confirm the
 * message each formula came from.
 * @param {Element[]} rows
 * @param {(row: Element) => boolean} [isStreaming]
 * @param {(key: string) => {seq: number|undefined, text: string}|null} [messageSeqOf]
 * @returns {Array<{id: string, turn: number, index: number, sourceTurn: number,
 *   messageKey: string, messageSeq?: number, tex: string, element: Element}>}
 */
function collectDomFormulas(rows, isStreaming, messageSeqOf) {
  var out = [];
  var counters = {};
  var list = Array.isArray(rows) ? rows : [];
  for (var i = 0; i < list.length; i++) {
    var row = list[i];
    if (!row) continue;
    var streaming = typeof isStreaming === 'function' ? isStreaming(row) : isStreamingRow(row);
    if (streaming) continue;
    var turn = formulaRowTurn(row);
    if (!turn) continue;
    var key = typeof row.getAttribute === 'function' ?
        row.getAttribute('data-chat-node-key') || '' : '';
    var found = collectRowFormulaElements(row);
    for (var j = 0; j < found.length; j++) {
      counters[turn] = (counters[turn] || 0) + 1;
      var index = counters[turn];
      var evidence = typeof messageSeqOf === 'function' && key ? messageSeqOf(key) : null;
      var messageSeq = evidence && Number.isSafeInteger(evidence.seq) && evidence.seq >= 0
        ? evidence.seq : undefined;
      out.push({
        id: 'F' + turn + '-' + index,
        turn: turn,
        index: index,
        sourceTurn: turn,
        messageKey: key,
        messageSeq: messageSeq,
        // The message's own Markdown source: the merge uses it to prove that
        // display vs inline is unambiguous for this message.
        messageText: evidence && typeof evidence.text === 'string' ? evidence.text : '',
        tex: found[j].tex,
        element: found[j].element
      });
    }
  }
  return out;
}

// Leading spaces of a line; tabs are handled separately and never count.
function leadingSpaces(line) {
  var match = /^ */.exec(String(line == null ? '' : line));
  return match ? match[0].length : 0;
}
// A thematic break (`- - -`, `***`) looks like a list marker to a naive scan.
function isThematicBreak(line) {
  return /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(String(line == null ? '' : line));
}
// A list marker at any column: used to detect nested lists, which end the
// provable column-0 item context rather than extending it.
function anyColumnListMarker(line) {
  return /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\S/.test(String(line == null ? '' : line));
}
// A column-0 list marker followed by exactly one ASCII space and content. The
// item's content column is where that content starts: 2 for `- x`, 3 for `1. x`.
function columnZeroListMarker(line) {
  var match = /^(?:([-*+])|(\d{1,9})([.)])) (?=\S)/.exec(String(line == null ? '' : line));
  if (!match) return null;
  return {column: match[1] ? 2 : match[2].length + 2, ordered: !match[1],
    number: match[2] ? Number(match[2]) : 0};
}

// Whether every display formula in one message is written in a form whose
// block/inline classification both halves agree on. The host extractor counts
// `$$…$$` / `\[…\]` pairs and column-0 math fences; the renderer only makes a
// block out of a pair that starts a line and ends one (or a fence), including
// one indented to align a column-0 list item's content. Any form in between -
// prose-inline `$$b$$`, emphasis-wrapped `**$$x$$**`, a quoted or nested-list
// math fence, `$$` inside indented code - can make the two counts agree while
// describing different formulas, so a message containing one is not provable
// from Tex alone and gets no badge.
function formulaDisplayUnambiguous(markdownText) {
  var source = String(markdownText == null ? '' : markdownText).replace(/\r\n?/g, '\n');
  // Nothing to prove is not a proof: without source text no badge is justified.
  if (!source.trim()) return false;
  // Raw HTML can hide formulas from the renderer. DSH absolute file links use
  // `[label](</path>)`; exempt only that destination from the HTML check, not
  // the label or the original source used for delimiter and fence checks.
  var htmlSource = source.replace(/(\[[^[\]\\\n]+\])\(<\/[^<>\\\n]+>\)/g, '$1');
  if (/<[A-Za-z/!?]/.test(htmlSource)) return false;
  // One delimiter family only. `\[…\]` has its own opener/closer rules in the
  // renderer, and a math fence is a third; mixing them lets two formulas swap
  // source positions while both counts still agree.
  if (source.indexOf('\\[') >= 0) return false;
  var lines = source.split('\n');
  var fenceClose = null;
  var block = null;          // {indent} of the open display block; 0 = top level
  var listColumn = null;     // content column of a provable column-0 list item
  var inParagraph = false;   // a plain content line not interrupted by a blank
  var blankBefore = false;
  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i];
    var trimmed = raw.trim();
    if (fenceClose) {
      if (fenceClose.test(raw)) {
        // The extractor can close on an indented line. Never skip past a
        // possible earlier closer while looking for a column-zero closer.
        if (/^[ \t]|[^\S \t]/.test(raw)) return false;
        fenceClose = null;
      }
      continue;
    }
    if (block) {
      if (block.indent > 0) {
        // A list-item display block: opener, body and closer must all align to
        // the item's content column. A deeper indent is code, a shallower one
        // belongs to another block, and a nested construct can make the two
        // halves count different formulas.
        if (/\t/.test(raw) || leadingSpaces(raw) !== block.indent) return false;
        if (trimmed === '$$') {
          block = null;
          continue;
        }
        // Same-indent lines inside the block are TeX, including lines that
        // start like a list marker. Sibling items have a different indent and
        // are already rejected by the alignment check above.
        if (raw.indexOf('$$') >= 0 || FORMULA_FENCE_OPEN.test(raw) ||
            isThematicBreak(raw)) return false;
        continue;
      }
      // Top-level block: the body is TeX and may be arbitrarily re-indented.
      if (trimmed === '$$') {
        if (raw.trimStart() !== raw) return false;
        block = null;
        continue;
      }
      // The body of a display block is TeX: no delimiter may appear inside it.
      if (raw.indexOf('$$') >= 0) return false;
      continue;
    }
    if (!trimmed) {
      blankBefore = true;
      inParagraph = false;
      continue;
    }
    // A nested list ends the column-0 item context: a formula aligned to the
    // outer item is a lazy continuation of the inner one, not its own block.
    if (leadingSpaces(raw) > 0 && anyColumnListMarker(raw) && !isThematicBreak(raw))
      listColumn = null;
    var marker = isThematicBreak(raw) ? null : columnZeroListMarker(raw);
    if (marker) {
      // A `$$` on the marker line is an inline formula, not a display block.
      if (raw.slice(marker.column).indexOf('$$') >= 0) return false;
      // A non-1 ordered marker inside a paragraph does not interrupt it.
      // Inside a list item it starts the next item, as `2. Next item` does.
      if (marker.ordered && marker.number !== 1 && inParagraph && listColumn === null) {
        inParagraph = true;
        blankBefore = false;
        continue;
      }
      listColumn = marker.column;
      inParagraph = false;
      blankBefore = false;
      continue;
    }
    // A top-level content line closes any preceding list item.
    if (leadingSpaces(raw) === 0) listColumn = null;
    // Only fence candidates need container inspection. Strip repeated quote,
    // list or heading markers to detect nested fences without treating them as
    // opaque: the extractor may not recognize their real open/close boundaries.
    var fenceLine = raw.replace(/^(?:[ \t]*(?:>|(?:[-*+]|\d+[.)]|#{1,6})(?=[ \t])))+/, '').trimStart();
    var fence = FORMULA_FENCE_OPEN.exec(fenceLine);
    if (fence) {
      if (fenceLine !== raw) return false;
      var info = fence[2].trim().toLowerCase();
      var fenceChar = fence[1].charAt(0);
      // A backtick fence whose info carries a backtick is text for the renderer
      // and a fence for the extractor, and a math fence is a display formula to
      // one side only in the forms the extractor tolerates.
      if (fenceChar === '`' && info.indexOf('`') >= 0) return false;
      if (info === 'math' || /^math\s/.test(info)) return false;
      fenceClose = new RegExp('^ {0,3}' + fenceChar + '{' + fence[1].length + ',}\\s*$');
      continue;
    }
    if (trimmed === '$$') {
      var indent = leadingSpaces(raw);
      if (indent === 0) {
        if (raw.trimStart() !== raw) return false;
        block = {indent: 0};
      } else {
        // Only a provable column-0 list item with an immediately preceding
        // content line may carry an indented display block.
        if (/\t/.test(raw) || listColumn === null || indent !== listColumn || blankBefore)
          return false;
        block = {indent: indent};
      }
      inParagraph = true;
      blankBefore = false;
      continue;
    }
    if (raw.indexOf('$$') < 0) {
      inParagraph = true;
      blankBefore = false;
      continue;
    }
    // A one-line `$$…$$` may also sit at a provable column-0 list item's
    // content column, under the same guard as a multi-line display block;
    // a top-level one must still start at column 0.
    var singleIndent = leadingSpaces(raw);
    if (singleIndent > 0 &&
        (/\t/.test(raw) || listColumn === null || singleIndent !== listColumn || blankBefore))
      return false;
    // A tab (or other non-space whitespace) is never a display-form indent.
    if (singleIndent === 0 && raw.trimStart() !== raw) return false;
    // One formula per line, and only in its exact `$$…$$` form: a second `$$`
    // run inside the line (`$$a$$ $$b$$`) has no proven pairing.
    var single = /^\$\$([\s\S]*)\$\$$/.exec(trimmed);
    if (single) {
      if (single[1].indexOf('$$') >= 0) return false;
      inParagraph = true;
      blankBefore = false;
      continue;
    }
    return false;
  }
  // An unclosed fence or display block is not reliably counted either.
  return !block && fenceClose === null;
}

// TeX compared across the two halves: whitespace is layout, not content, so a
// re-indented block must not read as a different formula.
function formulaTexKey(tex) {
  return String(tex == null ? '' : tex).replace(/\s+/g, ' ').trim();
}

// Merge the host projection (whole log, including unloaded turns) with the
// live DOM (exact element + measured TeX). The projection owns the ID, the TeX
// and the citation metadata; the DOM contributes only the element and message
// key, and only for the IDs the projection actually numbers that way.
//
// An ID is bound to a DOM element only when the turn's two ordered TeX lists
// agree up to that position: the DOM is numbered by walked `.katex-display`
// nodes, so one formula the host counts but the renderer treats as inline math
// (or a formula the renderer dropped as unparsable) shifts every later ID of
// that turn. Binding by the number alone would then point a citation at the
// wrong formula, which is worse than an unavailable jump: the citation keeps
// its projected TeX (the reader still shows the right formula) but that turn
// gets no badge past the first disagreement. A turn is never renumbered from
// the DOM to make the numbers line up.
/** @param {FormulaProjectionEntry[]|null} projected @param {any[]|null} domEntries
 * @returns {FormulaRegistry} */
function buildFormulaMap(projected, domEntries) {
  var map = new Map();
  var rows = new Map();
  function entryOf(source) {
    return {
      id: source.id,
      turn: Number(source.turn) || 0,
      index: Number(source.index) || 0,
      sourceTurn: Number(source.turn) || 0,
      seq: Number.isSafeInteger(source.seq) ? source.seq : undefined,
      messageSeq: Number.isSafeInteger(source.messageSeq) ? source.messageSeq : undefined,
      tex: String(source.tex == null ? '' : source.tex),
      lead: String(source.lead == null ? '' : source.lead),
      messageKey: '',
      element: null
    };
  }
  function attach(entry, source) {
    entry.element = source.element || null;
    entry.messageKey = source.messageKey || '';
    var key = entry.messageKey;
    if (!key) return;
    var list = rows.get(key);
    if (!list) {
      list = [];
      rows.set(key, list);
    }
    list.push(entry);
  }
  var domList = (Array.isArray(domEntries) ? domEntries : [])
    .filter(function(source) { return !!source && isFormulaId(source.id); });
  // `null`/`undefined` means the host projection service is absent: the DOM is
  // then the only numbering there is. An authoritative but empty projection ([])
  // is the opposite case - the host numbered nothing, so no DOM element may be
  // given a number of its own.
  if (!Array.isArray(projected)) {
    domList.forEach(function(source) {
      var merged = map.get(source.id) || entryOf(source);
      merged.tex = String(source.tex == null ? '' : source.tex) || merged.tex;
      if (!merged.turn) merged.turn = Number(source.turn) || 0;
      if (!merged.index) merged.index = Number(source.index) || 0;
      if (!map.has(source.id)) map.set(source.id, merged);
      attach(merged, source);
    });
    return {map: map, rows: rows};
  }
  var projectedList = projected
    .filter(function(source) { return !!source && isFormulaId(source.id); });
  projectedList.forEach(function(source) {
    map.set(source.id, entryOf(source));
  });
  var byTurn = new Map();
  function turnGroup(turn) {
    var group = byTurn.get(turn);
    if (!group) {
      group = {projected: [], dom: []};
      byTurn.set(turn, group);
    }
    return group;
  }
  projectedList.forEach(function(source) {
    turnGroup(Number(source.turn) || 0).projected.push(source);
  });
  domList.forEach(function(source) {
    turnGroup(Number(source.turn) || 0).dom.push(source);
  });
  // Bind only where the two halves describe the same formulas in the same
  // order. Identity comes from the message that carried each formula when both
  // sides expose its event seq (strictly better than a turn-wide guess: one
  // message can hold an inline `$$x$$` the renderer keeps inline next to a
  // display `x`, so source plus equal TeX alone is not a proof). Entries that
  // predate that evidence fall back to the turn itself.
  //
  // Either way the comparison is the whole ordered TeX list, not one position:
  // a formula the host counted but the renderer did not (inline math, indented
  // code, unparsable TeX) or a row that is not mounted yet makes the lengths
  // differ, and a difference means NO binding rather than a shifted one. The
  // cited ID keeps its projected TeX (the reader still shows the right
  // formula), affected elements get no badge, and numbers are never re-derived
  // from the DOM to close a gap.
  function bindSequence(projectedSeq, domSeq) {
    if (!projectedSeq.length || projectedSeq.length !== domSeq.length) return;
    for (var i = 0; i < projectedSeq.length; i++) {
      var wanted = map.get(projectedSeq[i].id);
      if (!wanted) return;
      if (formulaTexKey(wanted.tex) !== formulaTexKey(domSeq[i].tex)) return;
    }
    for (var j = 0; j < projectedSeq.length; j++) attach(map.get(projectedSeq[j].id), domSeq[j]);
  }
  function byMessageSeq(entries) {
    var groups = new Map();
    entries.forEach(function(entry) {
      var key = Number.isSafeInteger(entry.messageSeq) ? entry.messageSeq : -1;
      var bucket = groups.get(key);
      if (!bucket) {
        bucket = [];
        groups.set(key, bucket);
      }
      bucket.push(entry);
    });
    return groups;
  }
  // Only messages with provenance on BOTH sides are compared. An entry whose
  // event seq is unknown is never bound, and never degrades a sibling that does
  // have one: the alternative (grouping by turn) would pair a known entry with
  // the wrong message as soon as a single row lacks the evidence.
  byTurn.forEach(function(group) {
    if (!group.projected.length) return;
    var projectedSeq = group.projected.slice().sort(function(a, b) {
      return (Number(a.index) || 0) - (Number(b.index) || 0);
    });
    var projectedBySeq = byMessageSeq(projectedSeq);
    var domBySeq = byMessageSeq(group.dom);
    projectedBySeq.forEach(function(projectedMessage, messageSeq) {
      if (!(messageSeq >= 0)) return;
      var domMessage = domBySeq.get(messageSeq);
      if (!domMessage) return;
      // The message's own source text decides whether display vs inline is
      // provable; without it (or with a mixed form) the ids stay unbound.
      for (var i = 0; i < domMessage.length; i++) {
        if (!formulaDisplayUnambiguous(domMessage[i].messageText)) return;
      }
      bindSequence(projectedMessage, domMessage);
    });
  });
  return {map: map, rows: rows};
}

/** Formula entries in citation order (turn, then index). */
function formulaListOf(map) {
  var list = map instanceof Map ? Array.from(map.values()) : [];
  return list.sort(function(a, b) {
    return (a.turn || 0) - (b.turn || 0) || (a.index || 0) - (b.index || 0);
  });
}

// The composer's annotation chips keep their reference in the chip text
// (`!F2-1!`); some hosts also expose a data attribute. Both are accepted.
/** @param {Element|null|undefined} element @returns {string} */
function formulaChipId(element) {
  if (!element || typeof element.getAttribute !== 'function') return '';
  var attributes = ['data-dsh-anno-formula-ref',
    'data-dsh-anno-ref', 'data-ref', 'data-composer-ref', 'data-composer-chip-ref'];
  for (var i = 0; i < attributes.length; i++) {
    var value = element.getAttribute(attributes[i]);
    if (isFormulaId(value)) return value;
  }
  var text = element.textContent || '';
  var match = /(F\d+-\d+)/.exec(text);
  return match ? match[1] : '';
}

// Reader payload for one formula clip. `fallbackMarkdown` renders when the
// target turn is not paged into the chat snapshot.
function formulaReaderItem(entry) {
  var tex = String(entry && entry.tex == null ? '' : entry.tex);
  var fenced = '$$\n' + tex + '\n$$';
  var lead = String(entry && entry.lead == null ? '' : entry.lead);
  return {
    id: entry && entry.id || '',
    anchor: {
      messageKey: entry && entry.messageKey || '',
      sourceTurn: Number(entry && entry.turn) || 0,
      role: 'assistant',
      quote: fenced,
      exact: fenced,
      kind: 'math',
      tex: tex,
      formula: true,
      fallbackMarkdown: (lead ? lead + '\n\n' : '') + fenced
    }
  };
}

// ============================== §2 store ==============================
function createStore() {
  var sessionId = null;
  var data = {items: [], counters: {}};
  var listeners = [];
  // Bumped on every persisted mutation; the decorator uses it to tell a
  // real change from its own re-render.
  var rev = 0;

  function key() {
    return STORE_PREFIX + sessionId;
  }

  // Records are immutable: a mutation replaces the records it touches with
  // shallow copies and swaps in a new `items` array, so a snapshot only has to
  // copy the array and the counters map. No deep clone, no full-state
  // allocation per write - a busy session keeps the same objects for the
  // records nothing touched.
  function snapshotData() {
    return {
      items: data.items.slice(),
      counters: Object.assign({}, data.counters)
    };
  }

  function load(id) {
    sessionId = id || null;
    data = {items: [], counters: {}};
    if (!sessionId) return;
    try {
      var raw = localStorage.getItem(key());
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) {
          // Only canonical ids are loaded; non-canonical records are dropped at
          // load with no migration.
          data.items = parsed.items.filter(isValidItem).map(function(item) {
            item.type = isNote(item) ? 'note' : 'question';
            // `sentTurn` is additive: legacy records without it load unchanged,
            // and a corrupt value is dropped so the fork rule falls back to the
            // parent's user-message evidence instead of trusting it.
            if (item.sentTurn != null && !isValidSentTurn(item.sentTurn)) delete item.sentTurn;
            return item;
          });
        }
        if (parsed && parsed.counters && typeof parsed.counters === 'object')
          data.counters = parsed.counters;
      }
    } catch (_) {
    }
    data.items.forEach(function(item) {
      var counterKey = (isNote(item) ? 'N' : 'Q') + item.turn;
      data.counters[counterKey] = Math.max(Number(data.counters[counterKey]) || 0, item.c);
    });
    rev += 1;
    emit();
  }

  function persist() {
    if (!sessionId) return false;
    try {
      localStorage.setItem(
          key(),
          JSON.stringify(
              {version: 2, items: data.items, counters: data.counters}));
      return true;
    } catch (_) {
      return false;
    }
  }

  function emit() {
    var snapshot = listeners.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i]();
      } catch (_) {
      }
    }
  }

  // Run one mutation under write-after-publish: the in-memory state and every
  // subscriber only advance once `localStorage` accepted the new snapshot.
  // A failed write (quota, private mode, a throwing storage shim) rolls the
  // mutation back and reports false, so no caller renders a record a reload
  // would lose. `mutate` returns the natural result of the mutation, or false
  // when it changed nothing.
  function commit(mutate) {
    // Copy-on-write at the container level only: `items`/`counters` are ready
    // to be replaced, and mutators replace the records they change, so a
    // refused write drops the containers and leaves every existing record
    // object untouched.
    var before = data;
    data = {items: data.items.slice(), counters: Object.assign({}, data.counters)};
    var result;
    try {
      result = mutate();
    } catch (error) {
      data = before;
      throw error;
    }
    if (result === false) {
      data = before;
      return false;
    }
    if (!persist()) {
      data = before;
      return false;
    }
    rev += 1;
    emit();
    return result === undefined ? true : result;
  }

  // Counters mirror the highest c actually in use for one (turn, type). After a
  // renumber they are lowered to the new maximum, so the next allocation is
  // consecutive again instead of leaving a hole for a deleted id.
  function syncCounter(turn, note) {
    var counterKey = (note ? 'N' : 'Q') + turn;
    var max = 0;
    for (var i = 0; i < data.items.length; i++) {
      var item = data.items[i];
      if (isNote(item) === note && item.turn === turn && item.c > max) max = item.c;
    }
    if (max > 0)
      data.counters[counterKey] = max;
    else
      delete data.counters[counterKey];
  }

  // Remove one record from `data` and renumber its group.
  function applyRemove(id) {
    var at = -1;
    for (var i = 0; i < data.items.length; i++) {
      if (data.items[i].id === id) {
        at = i;
        break;
      }
    }
    if (at < 0) return false;
    var item = data.items[at];
    data.items = data.items.slice(0, at).concat(data.items.slice(at + 1));
    var changes = null;
    if (isNote(item))
      changes = renumberGroup(item.turn, 'note');
    else if (!item.sentAt)
      changes = renumberGroup(item.turn, 'question');
    return changes || {};
  }

  // Renumber one group in createdAt order. Notes always renumber from N-t-1;
  // unsent questions renumber from just after the highest sent question of the
  // same turn, so sent numbers never move or get reused. Returns a changes map
  // ({oldId:newId}) on change, otherwise null.
  function renumberGroup(turn, type) {
    var note = type === 'note';
    var group = data.items
                    .filter(function(item) {
                      return isNote(item) === note && item.turn === turn &&
                          (note || !item.sentAt);
                    })
                    .sort(byCreation);
    var offset = 0;
    if (!note) {
      for (var i = 0; i < data.items.length; i++) {
        var sent = data.items[i];
        if (isQuestion(sent) && sent.sentAt && sent.turn === turn && sent.c > offset)
          offset = sent.c;
      }
    }
    var changes = {}, changed = false;
    for (var j = 0; j < group.length; j++) {
      var item = group[j];
      var c = offset + j + 1;
      var id = (note ? 'N' : '') + turn + '-' + c;
      if (item.c !== c || item.id !== id || item.turn !== turn) {
        if (item.id !== id) changes[item.id] = id;
        changed = true;
        var at = data.items.indexOf(item);
        if (at >= 0)
          data.items[at] = Object.assign({}, item, {c: c, id: id, turn: turn});
      }
    }
    syncCounter(turn, note);
    return changed ? changes : null;
  }

  return {
    sessionId: function() {
      return sessionId;
    },
    version: function() {
      return rev;
    },
    // Cheap internal undo point for one mutation: the composer takes it right
    // before a delete/renumber and restores it when the matching draft rewrite
    // is rejected, so a failed draft edit never leaves records renumbered
    // behind a draft that still references the old ids.
    snapshotData: snapshotData,
    // Undo point restore, under the same publish-after-write rule as every
    // mutation: the restored state becomes visible only if it was persisted.
    // A refused restore keeps the current (already persisted) state instead of
    // leaving memory and disk apart.
    restoreData: function(snapshot) {
      if (!snapshot || !Array.isArray(snapshot.items)) return false;
      var before = data;
      data = {
        items: snapshot.items.slice(),
        counters: Object.assign({}, snapshot.counters || {})
      };
      if (!persist()) {
        data = before;
        return false;
      }
      rev += 1;
      emit();
      return true;
    },
    load: load,
    list: function() {
      return data.items.slice();
    },
    get: function(id) {
      for (var i = 0; i < data.items.length; i++)
        if (data.items[i].id === id) return data.items[i];
      return null;
    },
    pending: function() {
      return data.items.filter(function(item) {
        return isQuestion(item) && !item.sentAt;
      });
    },
    nextTag: function(turn, type) {
      return allocateTag(data.items, turn, type, data.counters);
    },
    add: function(entry) {
      return commit(function() {
        entry.type = isNote(entry) ? 'note' : 'question';
        var counterKey = (isNote(entry) ? 'N' : 'Q') + entry.turn;
        data.counters[counterKey] = Math.max(data.counters[counterKey] || 0, entry.c);
        data.items.push(entry);
        return entry;
      });
    },
    updateNote: function(id, note) {
      if (!this.get(id)) return false;
      return commit(function() {
        for (var i = 0; i < data.items.length; i++) {
          if (data.items[i].id !== id) continue;
          data.items[i] = Object.assign({}, data.items[i], {note: note, updatedAt: Date.now()});
          return true;
        }
        return false;
      });
    },
    // Delete one record. Deleting a note renumbers that source turn's notes;
    // deleting an unsent question renumbers that source turn's unsent
    // questions. Sent question numbers never move (and a deleted sent number is
    // not reused). Returns false when the id is unknown, otherwise the
    // {oldId:newId} renumber map (empty object when no id changed).
    remove: function(id) {
      return commit(function() {
        return applyRemove(id);
      });
    },
    // Renumber one (turn, type) group without deleting anything. type is
    // 'note' (all notes of the turn) or 'question' (unsent questions only;
    // sent ones keep their number). Returns {oldId:newId} or false.
    renumberTurn: function(turn, type) {
      return commit(function() {
        return renumberGroup(turn, type === 'note' ? 'note' : 'question') || false;
      });
    },
    // Mark questions as sent. `target` is either an id array (one optional
    // `sentTurn` applies to every id) or a Map/plain object keyed by id whose
    // value is that id's send turn. An already-sent question keeps its original
    // `sentAt`; its `sentTurn` is written (or confirmed) whenever the caller
    // supplies a valid turn, so a durable receipt can replace a local echo.
    markSent: function(target, sentTurn) {
      var at = Date.now();
      var mapped = !!target && typeof target === 'object' && typeof target.indexOf !== 'function';
      function requested(id) {
        if (!mapped) return target.indexOf(id) >= 0;
        if (typeof target.has === 'function') return target.has(id);
        return Object.prototype.hasOwnProperty.call(target, id);
      }
      function turnOf(id) {
        if (!mapped) return sentTurn;
        var value = typeof target.get === 'function' ? target.get(id) : target[id];
        return isValidSentTurn(value) ? value : sentTurn;
      }
      return commit(function() {
        var changed = false;
        for (var i = 0; i < data.items.length; i++) {
          var item = data.items[i];
          if (!isQuestion(item) || !requested(item.id)) continue;
          var turn = turnOf(item.id);
          /** @type {Record<string, any>|null} */
          var patch = null;
          if (!item.sentAt) patch = {sentAt: at};
          if (isValidSentTurn(turn) && item.sentTurn !== turn) {
            patch = patch || {};
            patch.sentTurn = turn;
          }
          if (!patch) continue;
          data.items[i] = Object.assign({}, item, patch);
          changed = true;
        }
        return changed;
      });
    },
    subscribe: function(fn) {
      listeners.push(fn);
      return function() {
        var at = listeners.indexOf(fn);
        if (at >= 0) listeners.splice(at, 1);
      };
    }
  };
}
