// Decoration is reversible; formula internals are never replaced.
var clusterPicks = new Map(), clusterMembers = new Map(), clusterOfAnno = new Map();
function clearClusters() {
  clusterPicks.clear();
  clusterMembers.clear();
  clusterOfAnno.clear();
}
function unwrapRow(row) {
  row.querySelectorAll('.dshAnnoDisplayTags').forEach(function(group) {
    group.remove();
  });
  // Source formula badges and their host marker are plugin-owned too: remove
  // the attribute/class pair so a plain host render is byte-identical again.
  row.querySelectorAll('.katex-display').forEach(function(element) {
    element.removeAttribute('data-dsh-anno-formula-id');
    element.classList.remove('dshAnnoFormulaHost');
  });
  row.querySelectorAll('span.' + OWN_CLASS + '.dshAnnoMark').forEach(function(mark) {
    mark.replaceWith.apply(mark, Array.from(mark.childNodes));
  });
  row.querySelectorAll('.dshAnnoAtomic').forEach(function(element) {
    element.classList.remove('dshAnnoMark', 'dshAnnoAtomic', 'dshAnnoMulti', 'dshAnnoNoteMark');
    ['data-dsh-anno-id', 'data-dsh-anno-tags', 'data-dsh-anno-cluster'].forEach(function(name) {
      element.removeAttribute(name);
    });
  });
  row.querySelectorAll('sup.' + OWN_CLASS + '.dshAnnoTag').forEach(function(tag) {
    tag.remove();
  });
  row.querySelectorAll('span.' + OWN_CLASS + '.dshAnnoReplyTag').forEach(function(tag) {
    tag.replaceWith(document.createTextNode('!' + tag.getAttribute('data-dsh-anno-reply') + '!'));
  });
}
// Decoration never rewrites formula/code internals or its own spans. One walker
// factory keeps that acceptance rule identical for merging and decorating.
/** @returns {Text[]} */
function decoratableTextNodes(root) {
  var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: function(node) {
      return node.nodeValue && !node.parentElement.closest('pre,.katex,math,svg,.' + OWN_CLASS) ?
          NodeFilter.FILTER_ACCEPT :
          NodeFilter.FILTER_REJECT;
    }
  });
  var nodes = [], node;
  while ((node = walker.nextNode())) nodes.push(/** @type {Text} */ (node));
  return nodes;
}
// An incremental host render can leave one visual line split across several
// adjacent text nodes. A `!n-m!` token spanning that boundary is invisible to a
// per-node pattern, so merge only the runs that actually hide one - merging
// adjacent text nodes keeps the rendered text byte-identical.
function mergeSplitTokens(root) {
  // Cheap short circuit: rows without a literal token have nothing to merge.
  if ((root.textContent || '').indexOf('!') < 0) return;
  var nodes = decoratableTextNodes(root);
  var token = /!(F?\d+)-(\d+)!/g;
  var i = 0;
  while (i < nodes.length) {
    var first = nodes[i];
    if (!first.parentNode) {
      i += 1;
      continue;
    }
    var run = [first], cursor = first.nextSibling;
    while (cursor && cursor.nodeType === 3 && cursor.nodeValue && run.length < 8) {
      run.push(/** @type {Text} */ (cursor));
      cursor = cursor.nextSibling;
    }
    if (run.length > 1) {
      var lengths = [], total = 0, joined = '';
      for (var r = 0; r < run.length; r++) {
        total += run[r].nodeValue.length;
        lengths.push(total);
        joined += run[r].nodeValue;
      }
      var split = false, match;
      token.lastIndex = 0;
      while (!split && (match = token.exec(joined)) !== null) {
        var start = match.index, end = start + match[0].length;
        for (var b = 1; b < run.length; b++) {
          if (start < lengths[b - 1] && end > lengths[b - 1]) {
            split = true;
            break;
          }
        }
      }
      if (split) {
        for (var c = 1; c < run.length; c++) {
          first.appendData(run[c].nodeValue);
          run[c].parentNode.removeChild(run[c]);
        }
      }
    }
    i += run.length;
  }
}

function decorateTokens(row, store, user, formulaLookup) {
  var attr = user ? 'data-dsh-anno-user-tag' : 'data-dsh-anno-reply';
  mergeSplitTokens(row);
  decoratableTextNodes(row).forEach(function(node) {
    var pattern = /!(F?\d+-\d+)!/g, match, last = 0, fragment = document.createDocumentFragment();
    while ((match = pattern.exec(node.nodeValue))) {
      var id = match[1];
      var item = store.get(id);
      var formula = !item && isFormulaId(id) && typeof formulaLookup === 'function' ?
          formulaLookup(id) : null;
      if (!isQuestion(item) && !formula) continue;
      fragment.appendChild(document.createTextNode(node.nodeValue.slice(last, match.index)));
      var tag = document.createElement('span');
      tag.className = OWN_CLASS + (user ? ' dshAnnoUserTag' : ' dshAnnoReplyTag') +
          (formula ? ' dshAnnoFormulaRef' : '');
      tag.setAttribute(attr, id);
      tag.setAttribute('data-dsh-anno-tag', id);
      if (formula) tag.setAttribute('data-dsh-anno-formula-ref', id);
      tag.textContent = id;
      fragment.appendChild(tag);
      last = pattern.lastIndex;
    }
    if (last) {
      fragment.appendChild(document.createTextNode(node.nodeValue.slice(last)));
      node.replaceWith(fragment);
    }
  });
}
function decorateReplyTags(row, store, formulaLookup) {
  decorateTokens(row, store, false, formulaLookup);
}
function decorateUserTags(row, store, formulaLookup) {
  decorateTokens(row, store, true, formulaLookup);
}
// The Markdown container of a sent user message is plugin-owned, but its text
// nodes are rendered by the host React tree. Decorate just that subtree so a
// freshly mounted bubble gets its `!n-m!` reference spans in the same pass; the
// hidden host bubble keeps its own decoration via decorateUserTags().
function decorateUserRichTags(root, store, formulaLookup) {
  if (!root || !root.querySelectorAll) return;
  // Cheap short circuit: a Markdown container without a literal token has
  // nothing to decorate, and this runs for every rendered user message per tick.
  if ((root.textContent || '').indexOf('!') < 0) return;
  decorateTokens(root, store, true, formulaLookup);
}
function unwrapUserRow(row) {
  row.querySelectorAll('span.' + OWN_CLASS + '.dshAnnoUserTag').forEach(function(tag) {
    tag.replaceWith(
        document.createTextNode('!' + tag.getAttribute('data-dsh-anno-user-tag') + '!'));
  });
}
function visibleAnnotations(resolved, rowKey) {
  var chosen = [];
  [false, true].forEach(function(note) {
    var clusters = [];
    resolved
        .filter(function(e) {
          return isNote(e.anno) === note;
        })
        .sort(function(a, b) {
          return a.start - b.start;
        })
        .forEach(function(e) {
          var last = clusters[clusters.length - 1];
          if (last && e.start < last.end) {
            last.items.push(e);
            last.end = Math.max(last.end, e.end);
          } else
            clusters.push({end: e.end, items: [e]});
        });
    clusters.forEach(function(cluster) {
      var sorted = cluster.items.sort(function(a, b) {
        return (b.anno.createdAt || 0) - (a.anno.createdAt || 0) || b.anno.c - a.anno.c;
      });
      var key = rowKey + '|' +
          sorted
              .map(function(e) {
                return e.anno.id;
              })
              .sort()
              .join(',');
      clusterMembers.set(key, sorted.map(function(e) {
        return {id: e.anno.id, createdAt: e.anno.createdAt};
      }));
      sorted.forEach(function(e) {
        clusterOfAnno.set(e.anno.id, key);
      });
      var picked = sorted.find(function(e) {
        return e.anno.id === clusterPicks.get(key);
      }) ||
          sorted[0];
      chosen.push({
        anno: picked.anno,
        start: picked.start,
        end: picked.end,
        cluster: key,
        multi: sorted.length > 1
      });
    });
  });
  return chosen;
}
function markAttributes(element, entries) {
  element.classList.add('dshAnnoMark');
  if (entries.some(function(e) {
        return isNote(e.anno);
      }))
    element.classList.add('dshAnnoNoteMark');
  element.setAttribute('data-dsh-anno-id', entries[0].anno.id);
  element.setAttribute(
      'data-dsh-anno-tags',
      entries
          .map(function(e) {
            return e.anno.id;
          })
          .join(' '));
  element.setAttribute('data-dsh-anno-cluster', entries[0].cluster);
}
function marker(entry) {
  var tag = document.createElement('sup');
  tag.className = OWN_CLASS + ' dshAnnoTag' + (entry.multi ? ' dshAnnoMulti' : '');
  tag.setAttribute('data-dsh-anno-tag', entry.anno.id);
  tag.setAttribute('data-dsh-anno-type', isNote(entry.anno) ? 'note' : 'question');
  tag.setAttribute('data-dsh-anno-cluster', entry.cluster);
  tag.setAttribute('data-dsh-anno-marker', '');
  tag.textContent = entry.anno.id;
  return tag;
}
// A source formula badge lives in the same `.dshAnnoDisplayTags` container the
// annotation markers use, but only when the row has formulas. The badge is not
// a `.dshAnnoMark`: a formula is not an editable annotation and must never
// trigger the underline hover/single-click toast.
function decorateRowFormulas(row, rowFormulas) {
  if (!row || typeof row.querySelectorAll !== 'function') return;
  if (isStreamingRow(row)) return;
  // Idempotent and self-contained: drop this pass's previous markers first so
  // a direct call cannot leave a stale id on a formula the host re-rendered.
  row.querySelectorAll('.katex-display[data-dsh-anno-formula-id]').forEach(function(element) {
    element.removeAttribute('data-dsh-anno-formula-id');
    element.classList.remove('dshAnnoFormulaHost');
  });
  row.querySelectorAll('sup.dshAnnoFormulaTag').forEach(function(tag) {
    tag.remove();
  });
  row.querySelectorAll('.dshAnnoDisplayTags').forEach(function(group) {
    if (!group.children || !group.children.length) group.remove();
  });
  var entries = Array.isArray(rowFormulas) ? rowFormulas : [];
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var element = entry && entry.element;
    if (!element || element.isConnected === false) continue;
    if (typeof row.contains === 'function' && !row.contains(element)) continue;
    element.setAttribute('data-dsh-anno-formula-id', entry.id);
    element.classList.add('dshAnnoFormulaHost');
    var group = element.querySelector('.dshAnnoDisplayTags');
    if (!group) {
      group = document.createElement('span');
      group.className = OWN_CLASS + ' dshAnnoDisplayTags';
      element.appendChild(group);
    }
    var tag = document.createElement('sup');
    tag.className = OWN_CLASS + ' dshAnnoTag dshAnnoFormulaTag';
    tag.textContent = entry.id;
    tag.setAttribute('data-dsh-anno-tag', entry.id);
    tag.setAttribute('data-dsh-anno-type', 'formula');
    tag.setAttribute('data-dsh-anno-marker', '');
    // Formula badges lead the group so a mixed formula keeps a stable order.
    if (group.firstChild) group.insertBefore(tag, group.firstChild);
    else group.appendChild(tag);
    // KaTeX's native \tag{} number sits vertically centred on the right edge;
    // lift our badge above it instead of covering the printed number.
    if (element.querySelector('.katex-tag') || element.querySelector('.tag'))
      group.classList.add('has-katex-tag');
    else
      group.classList.remove('has-katex-tag');
  }
}

function decorateRow(row, items) {
  unwrapRow(row);
  if (isStreamingRow(row) || !items.length) return;
  var map = buildTextMap(row);
  var resolved = items
                     .map(function(anno) {
                       var r = resolveInMap(map, anno.anchor);
                       return r && {anno: anno, start: r.start, end: r.end};
                     })
                     .filter(Boolean);
  var chosen = visibleAnnotations(resolved, row.getAttribute('data-chat-node-key') || '');
  chosen.forEach(function(e) {
    e.rawStart = map.map[e.start];
    e.rawEnd = map.map[e.end - 1] + 1;
  });
  map.pieces.forEach(function(piece) {
    var entries = chosen.filter(function(e) {
      return e.rawStart < piece.end && e.rawEnd > piece.start;
    });
    if (!entries.length) return;
    var ending = entries.filter(function(e) {
      return !map.pieces.some(function(p) {
        return p.start >= piece.end && p.start < e.rawEnd;
      });
    });
    if (piece.atomic) {
      markAttributes(piece.node, entries);
      piece.node.classList.add('dshAnnoAtomic');
      if (piece.node.matches('.katex-display') && ending.length) {
        var group = document.createElement('span');
        group.className = OWN_CLASS + ' dshAnnoDisplayTags';
        ending.forEach(function(entry) {
          group.appendChild(marker(entry));
        });
        piece.node.appendChild(group);
      } else {
        var after = piece.node;
        ending.forEach(function(e) {
          var tag = marker(e);
          after.after(tag);
          after = tag;
        });
      }
      return;
    }
    var text = piece.node.nodeValue, boundaries = [0, text.length];
    entries.forEach(function(e) {
      boundaries.push(
          Math.max(0, e.rawStart - piece.start), Math.min(text.length, e.rawEnd - piece.start));
    });
    boundaries = Array.from(new Set(boundaries)).sort(function(a, b) {
      return a - b;
    });
    var fragment = document.createDocumentFragment();
    for (var i = 0; i < boundaries.length - 1; i++) {
      var start = boundaries[i], end = boundaries[i + 1];
      if (end <= start) continue;
      var active = entries.filter(function(e) {
        return e.rawStart < piece.start + end && e.rawEnd > piece.start + start;
      });
      var node = document.createTextNode(text.slice(start, end));
      if (active.length) {
        var span = document.createElement('span');
        span.className = OWN_CLASS;
        markAttributes(span, active);
        span.appendChild(node);
        fragment.appendChild(span);
      } else
        fragment.appendChild(node);
      ending
          .filter(function(e) {
            return Math.min(piece.end, e.rawEnd) === piece.start + end;
          })
          .forEach(function(e) {
            fragment.appendChild(marker(e));
          });
    }
    piece.node.replaceWith(fragment);
  });
}
