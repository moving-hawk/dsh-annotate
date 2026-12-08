// ---------- pure sidebar helpers (unit-tested without a DOM) ----------
// The sidebar only ever copies the reference token: it never touches the
// composer draft, never focuses the input, and never opens a dialog.
function historyTagText(item) {
  return '!' + String(item && item.id || '') + '!';
}

function historyCopyMessage(item) {
  var tag = historyTagText(item);
  return t(isNote(item) ? 'history.copyNote' : 'history.copyQuestion', {tag: tag});
}

// Local-only filter for the three history tabs. A query matches the id (with
// or without the surrounding `!`, case-insensitive), an exact turn number, the
// source quote/exact text, or the note body. An empty query returns the list
// untouched so grouping, order and collapse state stay exactly as they were.
function filterHistoryItems(items, query) {
  var list = Array.isArray(items) ? items : [];
  var needle = String(query == null ? '' : query).replace(/!/g, '').trim().toLowerCase();
  if (!needle) return list.slice();
  return list.filter(function(item) {
    if (!item) return false;
    var id = String(item.id || '').toLowerCase();
    if (id && id.indexOf(needle) >= 0) return true;
    if (item.turn != null && String(item.turn) === needle) return true;
    var anchor = item.anchor || {};
    if (String(anchor.quote || '').toLowerCase().indexOf(needle) >= 0) return true;
    if (String(anchor.exact || '').toLowerCase().indexOf(needle) >= 0) return true;
    return String(item.note || '').toLowerCase().indexOf(needle) >= 0;
  });
}

function fallbackClipboardText(text) {
  if (typeof document === 'undefined' || !document.body ||
      typeof document.createElement !== 'function')
    return false;
  var area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  var prevFocus = /** @type {any} */ (document.activeElement);
  document.body.appendChild(area);
  var copied;
  try {
    if (typeof area.select === 'function') area.select();
    copied = typeof document.execCommand === 'function' && document.execCommand('copy') === true;
  } catch (_) {
    copied = false;
  }
  if (area.parentNode) area.parentNode.removeChild(area);
  // The hidden textarea steals focus while selected: give it back afterwards
  // so a copy from the sidebar does not move the caret out of the composer.
  if (prevFocus && typeof prevFocus.focus === 'function') {
    try {
      prevFocus.focus({preventScroll: true});
    } catch (_) {
    }
  }
  return copied;
}

// Clipboard writes degrade to the legacy textarea + execCommand path when the
// async Clipboard API is missing or rejects (older Web shells, denied grants).
// `onDone` reports the real outcome, because the async API can reject after
// the click has already returned a success toast.
function writeClipboardText(text, onDone) {
  var value = String(text == null ? '' : text);
  var clipboard = typeof navigator !== 'undefined' && navigator ? navigator.clipboard : null;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      var pending = clipboard.writeText(value);
      if (pending && typeof pending.then === 'function') {
        pending.then(function() {
          if (onDone) onDone(true);
        }, function() {
          var ok = fallbackClipboardText(value);
          if (onDone) onDone(ok);
        });
        return true;
      }
      if (onDone) onDone(true);
      return true;
    } catch (_) {
    }
  }
  var ok = fallbackClipboardText(value);
  if (onDone) onDone(ok);
  return ok;
}

function formatStamp(timestamp) {
  if (!timestamp) return '';
  var date = new Date(timestamp);
  if (!isFinite(date.getTime())) return '';
  function pad(value) {
    return value < 10 ? '0' + value : String(value);
  }
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
      pad(date.getHours()) + ':' + pad(date.getMinutes());
}

// The overlap test mixes `anchor.offset` (a canonical/raw offset supplied by
// the host) with a length. Both sides must use the same coordinate system, so
// the length is the normalized quote, never the raw string length.
function historyAnchorLength(anchor) {
  var a = anchor || {};
  return normalizeText(a.exact || a.quote).length;
}

// Other annotations of the same message whose interval intersects this one,
// ordered by creation time.
function historyOverlapsFor(item, items) {
  var a = item && item.anchor || {};
  if (!a.messageKey) return [];
  var start = typeof a.offset === 'number' ? a.offset : 0;
  var end = start + historyAnchorLength(a);
  return (Array.isArray(items) ? items : [])
      .filter(function(other) {
        if (!other || other.id === item.id) return false;
        var b = other.anchor || {};
        if (b.messageKey !== a.messageKey) return false;
        var bStart = typeof b.offset === 'number' ? b.offset : 0;
        var bEnd = bStart + historyAnchorLength(b);
        return start < bEnd && bStart < end;
      })
      .sort(function(x, y) {
        return (Number(x.createdAt) || 0) - (Number(y.createdAt) || 0);
      });
}

// Group order: record number first, then creation time. A corrupt string
// timestamp must coerce to 0 instead of poisoning the comparator with NaN.
function historyByC(a, b) {
  return (Number(a.c) || 0) - (Number(b.c) || 0) ||
      (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
}

// Pending questions can span multiple source turns: sort by turn, then c, then
// creation time.
function historyPendingOrder(a, b) {
  return (Number(a.turn) || 0) - (Number(b.turn) || 0) || historyByC(a, b);
}

// Annotation history sidebar and shortcut registration.
function registerAnnotationHistory(host, store, actions) {
  // Tab labels are translation keys read at render time, so the sidebar follows
  // a locale switch without rebuilding the component.
  var HISTORY_TABS = [
    {id: 'current', labelKey: 'history.tab.current'},
    {id: 'questions', labelKey: 'history.tab.questions'},
    {id: 'notes', labelKey: 'history.tab.notes'}
  ];

  // The history sidebar has three tabs. Every tab groups by turn and every
  // group can be collapsed; one `collapsed` map keyed by tab keeps the open
  // state when the user switches tabs. Notes are private, so only notes have
  // an editor; questions are created from the passage marker and referenced
  // by typing their id in the composer.
  function HistoryBody() {
    var bump = React.useState(0);
    var force = bump[1];
    var editState = React.useState(null);
    var editing = editState[0];
    var setEditing = editState[1];
    var tabState = React.useState('current');
    var tab = tabState[0];
    var setTab = tabState[1];
    var collapseState = React.useState({});
    var collapsed = collapseState[0];
    var setCollapsed = collapseState[1];
    var searchState = React.useState('');
    var query = searchState[0];
    var setQuery = searchState[1];
    var hoverLimitState = React.useState(function() {
      return typeof readHoverContextLimit === 'function' ? readHoverContextLimit() : 180;
    });
    var hoverLimit = hoverLimitState[0];
    var setHoverLimit = hoverLimitState[1];
    React.useEffect(function() {
      if (typeof subscribePluginSettings !== 'function') return undefined;
      return subscribePluginSettings(function(next) {
        if (next && typeof next.hoverContextLimit === 'number')
          setHoverLimit(next.hoverContextLimit);
      });
    }, []);
    // A locale switch re-renders the whole sidebar: headings, tabs, buttons and
    // empty states are all read through `t()` while rendering.
    React.useEffect(function() {
      return subscribeLocale(function() {
        force(function(n) { return n + 1; });
      });
    }, []);
    React.useEffect(function() {
      var sessionId = store.sessionId();
      return store.subscribe(function() {
        if (sessionId !== store.sessionId()) {
          sessionId = store.sessionId();
          setEditing(null);
          setCollapsed({});
          setTab('current');
          setQuery('');
        }
        force(function(n) {
          return n + 1;
        });
      });
    }, []);
    function startEdit(item) {
      setEditing({id: item.id, text: String(item.note || '')});
    }

    function saveEdit() {
      if (!editing) return;
      if (store.updateNote(editing.id, editing.text) === false) {
        // Keep the edit box open with its text: the record was not persisted.
        actions.toast(t('editor.saveFailed'));
        return;
      }
      setEditing(null);
      actions.decorateAll();
    }

    function cancelEdit() {
      setEditing(null);
    }

    function removeItem(id) {
      setEditing(function(current) {
        return current && current.id === id ? null : current;
      });
      actions.deleteAnno(id);
    }

    function toggleGroup(key) {
      var next = Object.assign({}, collapsed);
      next[key] = collapsed[key] !== true;
      setCollapsed(next);
    }

    function groupCollapsed(key) {
      return collapsed[key] === true;
    }

    function groupHead(key, label, count) {
      var isCollapsed = groupCollapsed(key);
      return h(
          'button', {
            type: 'button',
            key: key,
            className: 'dshAnnoSbGroupHead' + (isCollapsed ? ' is-collapsed' : ''),
            'data-dsh-anno-group': key,
            onClick: function() {
              toggleGroup(key);
            }
          },
          h('span', {className: 'dshAnnoSbGroupChevron'}, isCollapsed ? '▸' : '▾'),
          h('span', null, label),
          h('span', {className: 'dshAnnoSbGroupCount'},
              t('history.groupCount', {count: count})));
    }

    function renderGrouped(keyPrefix, items, labelOf) {
      var byTurn = {};
      items.forEach(function(item) {
        var turn = item.turn || 0;
        if (!byTurn[turn]) byTurn[turn] = [];
        byTurn[turn].push(item);
      });
      var turns = Object.keys(byTurn).map(Number).sort(function(a, b) {
        return a - b;
      });
      var out = [];
      // Never name a local `t`: the shared bundle scope already owns the
      // translation function.
      for (var gi = 0; gi < turns.length; gi++) {
        var turn = turns[gi];
        var group = byTurn[turn].slice().sort(historyByC);
        var groupKey = keyPrefix + turn;
        out.push(groupHead(groupKey, labelOf(turn), group.length));
        if (!groupCollapsed(groupKey)) {
          for (var i = 0; i < group.length; i++) out.push(renderItem(group[i]));
        }
      }
      return out;
    }

    function renderItem(item) {
      var isEditing = editing !== null && editing.id === item.id;
      var note = isNote(item);
      var sent = isQuestion(item) && item.sentAt != null;
      var quoteRaw = String(item.anchor && item.anchor.quote || '');
      var quote = truncate(normalizeText(quoteRaw), 220);
      var noteText = String(item.note || '').trim();
      // Markdown is an enhancement of the detail view: plain prose keeps the
      // existing truncated text node (and its innerText contract), only text
      // that actually looks like Markdown is rendered by the official renderer.
      var quoteRich = !isEditing && looksLikeMarkdown(quoteRaw);
      var noteRich = !isEditing && noteText !== '' && looksLikeMarkdown(noteText);
      var overlaps = historyOverlapsFor(item, store.list());
      // Never shadow the registerAnnotationHistory `actions` callbacks here:
      // every button below needs jumpTo/toggleReader/deleteAnno from them.
      var itemActions = [];
      itemActions.push(h(
          'button', {
            key: 'read',
            type: 'button',
            className: 'dshAnnoSbIcon dshAnnoSbRead',
            'data-dsh-anno-read-source': item.id,
            'aria-label': t('history.readSourceAria'),
            title: t('history.readSourceTitle'),
            onClick: function(event) {
              event.stopPropagation();
              var current = store.get(item.id) || item;
              actions.toggleReader(current, event.currentTarget, {
                container: event.currentTarget.closest('[data-dsh-anno-sidebar]') ||
                    undefined,
                posKey: 'side:' + current.id
              });
            }
          },
          '▤'));
      itemActions.push(h(
          'button', {
            key: 'copy',
            type: 'button',
            className: 'dshAnnoSbIcon dshAnnoSbCopy',
            'data-dsh-anno-copy-tag': item.id,
            'aria-label': t('history.copyTagAria'),
            title: t('history.copyTagTitle', {id: item.id}),
            onClick: function(event) {
              event.stopPropagation();
              var current = store.get(item.id) || item;
              var anchor = event.currentTarget;
              writeClipboardText(historyTagText(current), function(ok) {
                actions.toast(
                    ok ? historyCopyMessage(current) : t('history.copyFailed'), anchor);
              });
            }
          },
          '⧉'));
      if (note) {
        itemActions.push(h(
            'button', {
              key: 'edit',
              type: 'button',
              className: 'dshAnnoSbIcon',
              'data-dsh-anno-sb-edit': item.id,
              title: t('history.editNote'),
              onClick: function() {
                startEdit(item);
              }
            },
            '✎'));
      }
      if (note || !sent) {
        itemActions.push(h(
            'button', {
              key: 'del',
              type: 'button',
              className: 'dshAnnoSbIcon',
              'data-dsh-anno-sb-del': item.id,
              title: t(note ? 'history.deleteNote' : 'history.deleteQuestion'),
              onClick: function() {
                removeItem(item.id);
              }
            },
            '×'));
      }
      var children = [];
      if (itemActions.length) {
        children.push(
            h('div', {key: 'actions', className: 'dshAnnoSbTopActions'}, itemActions));
      }
      children.push(h(
          'div', {
            key: 'meta',
            className: 'dshAnnoSbItemMeta',
            style: {paddingRight: (itemActions.length * 19 + 6) + 'px'}
          },
          h(
              'button', {
                key: 'tag',
                type: 'button',
                className: 'dshAnnoSbItemTag',
                'data-dsh-anno-sb-tag': item.id,
                title: t('history.jumpToSource'),
                onClick: function(event) {
                  event.stopPropagation();
                  actions.jumpTo(item.id);
                }
              },
              item.id),
          h(
              'span', {key: 'kind', className: 'dshAnnoSbItemKind'},
              t('history.itemOrigin', {
                kind: t(note ? 'history.kindNote' : 'history.kindQuestion'),
                turn: (item.anchor && item.anchor.sourceTurn) || '?'
              })),
          (!note && !sent) ?
              h('span', {key: 'state', className: 'dshAnnoSbPending'},
                  t('history.pendingBadge')) :
              null,
          h('span', {key: 'time', className: 'dshAnnoSbTime'}, formatStamp(item.createdAt))));
      if (isEditing) {
        children.push(
            h('div', {key: 'quote', className: 'dshAnnoSbItemQuote'}, '“' + quote + '”'));
        children.push(h('textarea', {
          key: 'edit',
          className: 'dshAnnoSbEdit',
          value: editing.text,
          autoFocus: true,
          onChange: function(event) {
            setEditing({id: item.id, text: event.target.value});
          },
          onKeyDown: function(event) {
            if (event.key === 'Escape') {
              event.preventDefault();
              cancelEdit();
            }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
              event.preventDefault();
              saveEdit();
            }
          }
        }));
        children.push(
            h('div', {key: 'editActions', className: 'dshAnnoSbEditActions'},
              h('button', {
                type: 'button',
                className: 'dshAnnoSbBtn',
                'data-dsh-anno-sb-save': '',
                onClick: saveEdit
              },
                t('history.save')),
              h('button', {
                type: 'button',
                className: 'dshAnnoSbBtn is-ghost',
                'data-dsh-anno-sb-cancel': '',
                onClick: cancelEdit
              },
                t('history.cancel'))));
      } else {
        children.push(quoteRich ?
            h('div', {key: 'quote', className: 'dshAnnoSbItemQuote dshAnnoSbRich is-rich'},
              h(RichMarkdown, {text: quoteRaw, variant: 'compact'})) :
            h('div', {key: 'quote', className: 'dshAnnoSbItemQuote'}, '“' + quote + '”'));
        // A pending question shows only its id and source excerpt; its comment
        // is whatever the user writes under the reference in the composer.
        if (noteText && (note || sent)) {
          children.push(noteRich ?
              h('div', {key: 'note', className: 'dshAnnoSbItemNote dshAnnoSbRich is-rich'},
                h(RichMarkdown, {text: noteText, variant: 'compact'})) :
              h('div', {key: 'note', className: 'dshAnnoSbItemNote'}, noteText));
        }
      }
      if (overlaps.length) {
        children.push(
            h('div', {key: 'overlap', className: 'dshAnnoSbOverlap'},
              h('span', {key: 'label', className: 'dshAnnoSbOverlapLabel'},
                  t('history.overlap')),
              overlaps.map(function(other) {
                return h(
                    'button', {
                      key: other.id,
                      type: 'button',
                      className: 'dshAnnoSbOverlapTag',
                      'data-dsh-anno-sb-overlap': other.id,
                      title: t('history.jumpToOverlap'),
                      onClick: function(event) {
                        event.stopPropagation();
                        actions.jumpTo(other.id);
                      }
                    },
                    other.id);
              })));
      }
      return h(
          'div', {
            key: item.id,
            className: 'dshAnnoSbItem',
            'data-dsh-anno-row': item.id,
            'data-dsh-anno-type': note ? 'note' : 'question',
            'data-dsh-anno-state': note ? 'note' : (sent ? 'sent' : 'pending'),
            onContextMenu: function(event) {
              event.preventDefault();
              event.stopPropagation();
              var current = store.get(item.id) || item;
              actions.toggleReader(current, event.currentTarget, {
                container: event.currentTarget.closest('[data-dsh-anno-sidebar]') ||
                    undefined,
                posKey: 'side:' + current.id
              });
            }
          },
          children);
    }

    var all = store.list().slice();
    var pending = all
                      .filter(function(item) {
                        return isQuestion(item) && !item.sentAt;
                      })
                      .sort(historyPendingOrder);
    var sentQuestions = all.filter(function(item) {
      return isQuestion(item) && item.sentAt;
    });
    var notes = all.filter(function(item) {
      return isNote(item);
    });
    var currentTurn = host.lastTurn();
    var currentNotes = notes
                           .filter(function(item) {
                             return item.turn === currentTurn;
                           })
                           .sort(historyByC);
    var counts = {
      current: pending.length + currentNotes.length,
      questions: sentQuestions.length,
      notes: notes.length
    };

    // Filtering is local and read-only: the store is never rewritten, and with
    // an empty query every list below is the original one (same order, same
    // collapse keys, same grouping).
    var searching = String(query == null ? '' : query).trim() !== '';
    var visiblePending = searching ? filterHistoryItems(pending, query) : pending;
    var visibleCurrentNotes =
        searching ? filterHistoryItems(currentNotes, query) : currentNotes;
    var visibleSent = searching ? filterHistoryItems(sentQuestions, query) : sentQuestions;
    var visibleNotes = searching ? filterHistoryItems(notes, query) : notes;
    var visibleCount = tab === 'current' ?
        visiblePending.length + visibleCurrentNotes.length :
        tab === 'questions' ? visibleSent.length : visibleNotes.length;

    var children = [
      h(
          'div', {className: 'dshAnnoSbHead', key: 'head'},
          h('div', {className: 'dshAnnoSbTitle', key: 'title'}, t('history.title')),
          h('span', {className: 'dshAnnoSbVersion', key: 'version'}, 'v' + PLUGIN_VERSION),
          h(
              'div', {className: 'dshAnnoSbSub', key: 'sub'},
              t('history.totalCount', {total: all.length}) +
                  (pending.length ?
                      t('history.pendingCount', {pending: pending.length}) : ''))),
      h(
          'div', {className: 'dshAnnoSbPref', key: 'pref'},
          h('span', {className: 'dshAnnoSbPrefLabel'}, t('history.prefLabel')),
          h(
              'div', {className: 'dshAnnoSbPrefGroup', role: 'group',
                'aria-label': t('history.prefGroupAria')},
              (typeof HOVER_CONTEXT_PRESETS !== 'undefined' ? HOVER_CONTEXT_PRESETS : [80, 180, 360])
                  .map(function(preset) {
                    var active = hoverLimit === preset;
                    return h(
                        'button', {
                          key: String(preset),
                          type: 'button',
                          className: 'dshAnnoSbPrefBtn' + (active ? ' is-active' : ''),
                          'data-dsh-anno-hover-limit': String(preset),
                          'aria-pressed': active ? 'true' : 'false',
                          onClick: function() {
                            var next = typeof writeHoverContextLimit === 'function' ?
                                writeHoverContextLimit(preset) : preset;
                            setHoverLimit(next);
                          }
                        },
                        String(preset));
                  }))),
      h(
          'div', {className: 'dshAnnoSbTabs', key: 'tabs'},
          HISTORY_TABS.map(function(spec) {
            return h(
                'button', {
                  key: spec.id,
                  type: 'button',
                  className: 'dshAnnoSbTab' + (tab === spec.id ? ' is-active' : ''),
                  'data-dsh-anno-tab': spec.id,
                  onClick: function() {
                    setTab(spec.id);
                  }
                },
                t(spec.labelKey),
                h('span', {className: 'dshAnnoSbTabCount'}, String(counts[spec.id])));
          })),
      h(
          'div', {className: 'dshAnnoSbSearch', key: 'search'},
          h('input', {
            type: 'text',
            className: 'dshAnnoSbSearchInput',
            'data-dsh-anno-search': '',
            'aria-label': t('history.searchAria'),
            placeholder: t('history.searchPlaceholder'),
            value: query,
            onChange: function(event) {
              setQuery(event.target.value);
            },
            onKeyDown: function(event) {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              }
            }
          }),
          query ? h(
              'button', {
                key: 'clear',
                type: 'button',
                className: 'dshAnnoSbSearchClear',
                'data-dsh-anno-search-clear': '',
                'aria-label': t('history.clearSearch'),
                title: t('history.clearSearch'),
                onClick: function() {
                  setQuery('');
                }
              },
              '×') :
              null)
    ];

    if (searching) {
      children.push(h(
          'div', {className: 'dshAnnoSbSearchMeta', key: 'searchMeta'},
          t('history.matchCount', {visible: visibleCount, total: counts[tab]})));
    }

    if (tab === 'current') {
      if (!visiblePending.length && !visibleCurrentNotes.length) {
        children.push(
            h('div', {className: 'dshAnnoSbEmpty', key: 'empty'},
              searching ? t('history.noMatch') : t('history.emptyCurrent')));
      } else {
        // Ascending by turn: this reply's notes come before the next question.
        if (visibleCurrentNotes.length) {
          var noteKey = 'current:n:' + currentTurn;
          children.push(groupHead(
              noteKey, t('history.currentNotesGroup', {turn: currentTurn}),
              visibleCurrentNotes.length));
          if (!groupCollapsed(noteKey)) {
            for (var c = 0; c < visibleCurrentNotes.length; c++)
              children.push(renderItem(visibleCurrentNotes[c]));
          }
        }
        if (visiblePending.length) {
          children.push(groupHead('current:q', t('history.pendingGroup'), visiblePending.length));
          if (!groupCollapsed('current:q')) {
            for (var p = 0; p < visiblePending.length; p++)
              children.push(renderItem(visiblePending[p]));
          }
        }
      }
    } else if (tab === 'questions') {
      if (!visibleSent.length) {
        children.push(
            h('div', {className: 'dshAnnoSbEmpty', key: 'empty'},
              searching ? t('history.noMatch') : t('history.emptyQuestions')));
      } else {
        children = children.concat(renderGrouped('questions:', visibleSent, function(turn) {
          return t('history.turnReply', {turn: turn});
        }));
      }
    } else {
      if (!visibleNotes.length) {
        children.push(
            h('div', {className: 'dshAnnoSbEmpty', key: 'empty'},
              searching ? t('history.noMatch') : t('history.emptyNotes')));
      } else {
        children = children.concat(renderGrouped('notes:', visibleNotes, function(turn) {
          return t('history.turnReply', {turn: turn});
        }));
      }
    }

    if (tab === 'current') {
      children.push(h(
          'div', {className: 'dshAnnoSbHint', key: 'hint'},
          h(
              'span', {className: 'dshAnnoSbHintText'},
              t('history.hint')),
          pending.length ? h(
              'button', {
                key: 'copyAll',
                type: 'button',
                className: 'dshAnnoSbHintCopy',
                'data-dsh-anno-copy-all': '',
                title: t('history.copyAllTitle'),
                onClick: function(event) {
                  var anchor = event.currentTarget;
                  writeClipboardText('!all!', function(ok) {
                    actions.toast(
                        ok ? t('history.copyAllDone') : t('history.copyFailed'),
                        anchor);
                  });
                }
              },
              t('history.copyAllLabel')) :
              null));
    }

    return h(
        'div', {className: 'dshAnnoSb', 'data-dsh-anno-sidebar': ''},
        h('div', {className: 'dshAnnoSbList'}, children));
  }

  host.registerHistory({
    id: HISTORY_ID,
    kind: HISTORY_KIND,
    priority: 'extension',
    title: function() { return t('history.tabTitle'); },
    guide: [{id: 'history', order: 60, title: function() { return t('history.guideTitle'); },
      description: function() { return t('history.guideDesc'); }}]
  }, HistoryBody);

  // Optional host keybinding toggles the annotation tab. The shortcut service is
  // injected dynamically, so hosts without it (and the synthetic fixture) skip
  // this without breaking anything.
  //
  // The registry validates every declared profile default inside register() and
  // throws for a reserved or conflicting binding, so the map must be valid in
  // one shot (no second registration). Desktop and Web on macOS/Windows accept
  // three modifiers; Web Linux accepts only Ctrl+/, Ctrl+Shift+, and
  // Ctrl+Shift+. — and Ctrl+/ is already the host's shortcuts.open — so the
  // period chord is used there. The user can rebind it in Settings → Shortcuts.
  function historyShortcutDefaults() {
    return {
      'desktop:macos': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'desktop:windows': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'desktop:linux': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'web:macos': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'web:windows': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'web:linux': {code: 'Period', modifiers: ['primary', 'shift']}
    };
  }

  // Is the annotation tab rendering on screen right now? commandTarget() only
  // resolves elements that live in a live dock pane (or float) whose dock column
  // is expanded, so a non-null answer means "the annotation page is visible".
  function annotationSidebarTarget(panel) {
    if (!panel || typeof panel.commandTarget !== 'function') return null;
    var roots = document.querySelectorAll('[data-dsh-anno-sidebar]');
    for (var i = 0; i < roots.length; i++) {
      var root = roots[i];
      if (!root || !root.isConnected) continue;
      var target;
      try {
        target = panel.commandTarget(root);
      } catch (_) {
        target = null;
      }
      if (target) return target;
    }
    return null;
  }

  // The shortcut is a same-key toggle: while the annotation page is on screen it
  // closes it, otherwise it opens/switches to it. "On screen" is decided by
  // commandTarget(annotation root) rather than by the active tab, because the
  // annotation tab may be visible while another page is current in the dock
  // column. Closing goes through hide(tabId) so both a floating page and an
  // expanded dock column are covered; hosts without hide() fall back to
  // toggleExpanded(), and hosts with neither fall back to plain opening.
  function historyShortcutCommand() {
    return {
      id: 'dsh-annotate.history',
      label: function() {
        return t('history.shortcutLabel');
      },
      aliases: ['annotations', 'toggle annotations', '批注'],
      defaults: historyShortcutDefaults(),
      regions: ['page', 'editable', 'terminal'],
      modals: [],
      resolve: function(context) {
        var panel = host.sidebar();
        if (!panel || typeof panel.commandTarget !== 'function' ||
            typeof panel.openTabFromTarget !== 'function')
          return {status: 'blocked', reason: t('history.unavailable')};
        var target;
        try {
          target = panel.commandTarget(context && context.target);
        } catch (_) {
          target = null;
        }
        if (!target) return {status: 'blocked', reason: t('history.unavailable')};
        return {
          status: 'handled',
          run: function() {
            var live;
            try {
              live = annotationSidebarTarget(panel);
            } catch (_) {
              live = null;
            }
            if (live) {
              try {
                if (live.tabId !== undefined && live.tabId !== null &&
                    typeof panel.hide === 'function') {
                  panel.hide(live.tabId);
                  return;
                }
                if (typeof panel.toggleExpanded === 'function' &&
                    (typeof panel.isExpanded !== 'function' || panel.isExpanded())) {
                  panel.toggleExpanded();
                  return;
                }
              } catch (_) {
              }
            }
            try {
              panel.openTabFromTarget(HISTORY_KIND, target);
            } catch (_) {
              actions.toast(t('history.sidebarOpenFailed'));
            }
          }
        };
      }
    };
  }

  host.registerShortcut(historyShortcutCommand());
}
