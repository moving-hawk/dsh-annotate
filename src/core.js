// ============================== §0 pure helpers ==============================
var STYLE_ID = 'dsh-annotate-style';
var STORE_PREFIX = 'dsh-annotate/v1/';
var READER_POS_KEY = 'dsh-annotate/v1/reader-positions';
var FORK_CUT_KEY = 'dsh-annotate/v1/fork-cuts';
var BLOCK_HEAD = '【批注】';
var BLOCK_TAIL_PREFIX = '（回答时请用 ';
var OWN_CLASS = 'dshAnnoOwn';
var ROW_SELECTOR = '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
    '[data-chat-flow-kind="assistant-step"][data-chat-node-key]';
var USER_ROW_SELECTOR = '[data-chat-flow-kind="user"]';
var PLUGIN_VERSION = '0.15.0';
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

function buildBlock(items) {
  if (!items || items.length === 0) return '';
  var sorted = items.filter(isQuestion).sort(function(a, b) {
    return (a.turn - b.turn) || (a.c - b.c);
  });
  if (!sorted.length) return '';
  var lines = [];
  lines.push(BLOCK_HEAD + '以下是我对前文做的批注，请结合引用的原文与位置理解。');
  lines.push('');
  for (var i = 0; i < sorted.length; i++) {
    var item = sorted[i];
    var anchor = item.anchor || {};
    lines.push('- ' + item.id + '｜位置：' + locationText(anchor));
    lines.push('  原文：“' + truncate(normalizeText(anchor.quote), 400) + '”');
    var note = String(item.note || '').replace(/\s*\n\s*/g, ' ').trim();
    lines.push('  注释：' + (note || '（仅标记原文，无补充说明）'));
  }
  lines.push('');
  lines.push(BLOCK_TAIL_PREFIX + sorted[0].id + ' 这样的编号指代对应批注。）');
  return lines.join('\n');
}

// Remove a previously inserted annotation block from a draft, preserving
// everything the user typed. `blockText` is the exact block we last wrote.
function stripExistingBlock(draft, blockText) {
  var text = String(draft == null ? '' : draft);
  if (!text) return '';
  if (blockText && text.indexOf(blockText) === 0) {
    return text.slice(blockText.length).replace(/^\n+/, '');
  }
  if (text.indexOf(BLOCK_HEAD) === 0) {
    var tail = text.indexOf(BLOCK_TAIL_PREFIX);
    if (tail >= 0) {
      var lineEnd = text.indexOf('\n', tail);
      if (lineEnd < 0) return '';
      var rest = text.slice(lineEnd + 1).replace(/^\n/, '');
      return rest;
    }
    var blank = text.indexOf('\n\n');
    return blank < 0 ? '' : text.slice(blank + 2);
  }
  return text;
}

function migrateId(value) {
  var match = /^t(\d+)c(\d+)$/.exec(String(value == null ? '' : value));
  return match ? match[1] + '-' + match[2] : String(value == null ? '' : value);
}

function isValidItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.id !== 'string' || !/^(t\d+c\d+|N?\d+-\d+)$/.test(item.id)) return false;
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

// ============================== §2 store ==============================
function createStore() {
  var sessionId = null;
  var data = {items: [], block: '', counters: {}};
  var listeners = [];
  // Bumped on every persisted mutation; the decorator uses it to tell a
  // real change from its own re-render.
  var rev = 0;

  function key() {
    return STORE_PREFIX + sessionId;
  }

  function load(id) {
    sessionId = id || null;
    data = {items: [], block: '', counters: {}};
    if (!sessionId) return;
    try {
      var raw = localStorage.getItem(key());
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) {
          data.items = parsed.items.filter(isValidItem).map(function(item) {
            item.id = migrateId(item.id);
            item.type = isNote(item) ? 'note' : 'question';
            if (Array.isArray(item.previousTags)) {
              item.previousTags = item.previousTags.map(migrateId);
            }
            return item;
          });
        }
        if (parsed && parsed.counters && typeof parsed.counters === 'object')
          data.counters = parsed.counters;
        if (parsed && typeof parsed.block === 'string') data.block = parsed.block;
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
              {version: 2, items: data.items, block: data.block, counters: data.counters}));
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
    block: function() {
      return data.block;
    },
    setBlock: function(text) {
      if (data.block === text) return;
      data.block = text || '';
      persist();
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
    remove: function(id) {
      var next = data.items.filter(function(item) {
        return item.id !== id;
      });
      if (next.length === data.items.length) return false;
      data.items = next;
      commit();
      return true;
    },
    renumber: function(turn) {
      var pending = data.items
                        .filter(function(item) {
                          return isQuestion(item) && !item.sentAt;
                        })
                        .sort(function(a, b) {
                          return (a.createdAt || 0) - (b.createdAt || 0);
                        });
      var changes = {};
      var used = data.items
                     .filter(function(item) {
                       return isQuestion(item) && item.sentAt && item.turn === turn;
                     })
                     .reduce(function(n, item) {
                       return Math.max(n, item.c);
                     }, 0);
      for (var i = 0; i < pending.length; i++) {
        var item = pending[i];
        var c = used + i + 1;
        var id = turn + '-' + c;
        if (item.turn !== turn || item.c !== c || item.id !== id) {
          changes[item.id] = id;
          item.turn = turn;
          item.c = c;
          item.id = id;
        }
      }
      data.counters['Q' + turn] = Math.max(data.counters['Q' + turn] || 0, used + pending.length);
      if (Object.keys(changes).length) {
        commit();
        return changes;
      }
      return false;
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
