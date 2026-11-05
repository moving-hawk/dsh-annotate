// ============================== §0 pure helpers ==============================
var STYLE_ID = 'dsh-annotate-style';
var STORE_PREFIX = 'dsh-annotate/v1/';
var READER_POS_KEY = 'dsh-annotate/v1/reader-positions';
var FORK_CUT_KEY = 'dsh-annotate/v1/fork-cuts';
var OWN_CLASS = 'dshAnnoOwn';
var ROW_SELECTOR = '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
    '[data-chat-flow-kind="assistant-step"][data-chat-node-key]';
var USER_ROW_SELECTOR = '[data-chat-flow-kind="user"]';
var PLUGIN_VERSION = '0.17.3';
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

function byCreation(a, b) {
  return (a.createdAt || 0) - (b.createdAt || 0) || (a.c || 0) - (b.c || 0) ||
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

// After a located row, the comment runs until a Markdown hard break (two or
// more spaces before a newline/end), the next !n-m! reference, or EOF. The
// terminating spaces are never part of the comment.
function commentAfter(messageText, from) {
  var tail = String(messageText == null ? '' : messageText).slice(from);
  var end = tail.length;
  var hardBreak = tail.search(/ {2,}(?=\n|$)/);
  if (hardBreak >= 0) end = Math.min(end, hardBreak);
  var nextRow = tail.search(/!\d+-\d+!/);
  if (nextRow >= 0) end = Math.min(end, nextRow);
  return tail.slice(0, end).trim();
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
  var at = row ? text.indexOf(row) : -1;
  if (at >= 0) return commentAfter(text, at + row.length);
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
  if (a.sourceTurn) parts.push('第' + a.sourceTurn + '轮');
  if (a.role === 'user')
    parts.push('你');
  else
    parts.push('助手');
  if (a.heading) parts.push('「' + truncate(a.heading, 24) + '」');
  if (a.blockIndex) parts.push('第' + a.blockIndex + '个正文块');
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
function draftEndSpan(snapshot) {
  var end = String(snapshot.draft || '').length;
  (snapshot.occurrences || []).forEach(function(occurrence) {
    end -= occurrence.length - 1;
  });
  return {start: end, end: end, draftRev: snapshot.draftRev};
}

// Only user nodes in the current bound snapshot qualify as sent questions.
function userQuestionEntries(snapshot, id) {
  if (!snapshot || !snapshot.nodes || !Array.isArray(snapshot.order)) return [];
  return snapshot.order
      .map(function(key) {
        var node = snapshot.nodes.get(key);
        if (!node || node.kind !== 'user' || !node.data) return null;
        var text = (node.data.content || [])
                       .filter(function(block) {
                         return (block.type === 'text' || block.kind === 'text') &&
                             typeof block.text === 'string';
                       })
                       .map(function(block) {
                         return block.text;
                       })
                       .join('\n');
        if (!text.includes('!' + id + '!')) return null;
        return {key: key, text: text, turn: node.location && node.location.turn || 0};
      })
      .filter(Boolean);
}

// Raw text of one user node in the public chat snapshot. The plugin decorates
// the user bubble's DOM (`!n-m!` becomes a span), so the rendered DOM is not
// reversible: the sent message must always be read from here. Tolerates a Map or
// a plain object for `nodes`, a missing node and both content shapes.
function userNodeText(snapshot, key) {
  if (!snapshot || !key) return '';
  var nodes = snapshot.nodes;
  if (!nodes) return '';
  var node = null;
  if (typeof nodes.get === 'function')
    node = nodes.get(key);
  else if (Object.prototype.hasOwnProperty.call(nodes, key))
    node = nodes[key];
  if (!node || node.kind !== 'user' || !node.data) return '';
  var blocks = Array.isArray(node.data.content) ?
      node.data.content :
      (Array.isArray(node.data.blocks) ? node.data.blocks : []);
  return blocks
      .filter(function(block) {
        return block && (block.type === 'text' || block.kind === 'text') &&
            typeof block.text === 'string';
      })
      .map(function(block) {
        return block.text;
      })
      .join('\n');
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

  function load(id) {
    sessionId = id || null;
    data = {items: [], counters: {}};
    if (!sessionId) return;
    try {
      var raw = localStorage.getItem(key());
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) {
          // v0.16 drops the tNcM/v1 shapes outright: only canonical ids are
          // loaded, with no legacy migration.
          data.items = parsed.items.filter(isValidItem).map(function(item) {
            item.type = isNote(item) ? 'note' : 'question';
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
    if (!sessionId) return;
    try {
      localStorage.setItem(
          key(),
          JSON.stringify(
              {version: 2, items: data.items, counters: data.counters}));
    } catch (_) {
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

  function commit() {
    rev += 1;
    persist();
    emit();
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
      if (item.c !== c || item.id !== id) {
        changes[item.id] = id;
        changed = true;
        item.c = c;
        item.id = id;
      }
      item.turn = turn;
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
      entry.type = isNote(entry) ? 'note' : 'question';
      var counterKey = (isNote(entry) ? 'N' : 'Q') + entry.turn;
      data.counters[counterKey] = Math.max(data.counters[counterKey] || 0, entry.c);
      data.items.push(entry);
      commit();
      return entry;
    },
    updateNote: function(id, note) {
      var item = this.get(id);
      if (!item) return false;
      item.note = note;
      item.updatedAt = Date.now();
      commit();
      return true;
    },
    // Delete one record. Deleting a note renumbers that source turn's notes;
    // deleting an unsent question renumbers that question turn's unsent
    // questions. Sent question numbers never move (and a deleted sent number is
    // not reused). Returns false when the id is unknown, otherwise the
    // {oldId:newId} renumber map (empty object when no id changed).
    remove: function(id) {
      var at = -1;
      for (var i = 0; i < data.items.length; i++) {
        if (data.items[i].id === id) {
          at = i;
          break;
        }
      }
      if (at < 0) return false;
      var item = data.items[at];
      data.items.splice(at, 1);
      var changes = null;
      if (isNote(item))
        changes = renumberGroup(item.turn, 'note');
      else if (!item.sentAt)
        changes = renumberGroup(item.turn, 'question');
      commit();
      return changes || {};
    },
    // Renumber one (turn, type) group without deleting anything. type is
    // 'note' (all notes of the turn) or 'question' (unsent questions only;
    // sent ones keep their number). Returns {oldId:newId} or false.
    renumberTurn: function(turn, type) {
      var changes = renumberGroup(turn, type === 'note' ? 'note' : 'question');
      if (!changes) return false;
      commit();
      return changes;
    },
    // After a send, move every unsent question to `turn` and number them
    // consecutively by createdAt, starting after any sent question already in
    // that turn. Sent questions are untouched. Returns {oldId:newId} or false.
    movePendingTo: function(turn) {
      var pending = data.items
                        .filter(function(item) {
                          return isQuestion(item) && !item.sentAt;
                        })
                        .sort(byCreation);
      if (!pending.length) return false;
      var offset = 0, i;
      for (i = 0; i < data.items.length; i++) {
        var sent = data.items[i];
        if (isQuestion(sent) && sent.sentAt && sent.turn === turn && sent.c > offset)
          offset = sent.c;
      }
      var changes = {}, changed = false, touched = {};
      for (i = 0; i < pending.length; i++) {
        var item = pending[i];
        touched[item.turn] = true;
        var c = offset + i + 1;
        var id = turn + '-' + c;
        if (item.turn !== turn || item.c !== c || item.id !== id) {
          changes[item.id] = id;
          changed = true;
          item.turn = turn;
          item.c = c;
          item.id = id;
        }
      }
      touched[turn] = true;
      Object.keys(touched).forEach(function(key) {
        syncCounter(Number(key), false);
      });
      if (!changed) return false;
      commit();
      return changes;
    },
    markSent: function(ids) {
      var at = Date.now();
      var changed = false;
      for (var i = 0; i < data.items.length; i++) {
        if (isQuestion(data.items[i]) && ids.indexOf(data.items[i].id) >= 0 &&
            !data.items[i].sentAt) {
          data.items[i].sentAt = at;
          changed = true;
        }
      }
      if (changed) commit();
      return changed;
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
