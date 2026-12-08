// Decoration is reversible; formula internals are never replaced.
var clusterPicks = new Map(), clusterMembers = new Map(), clusterOfAnno = new Map();
function clearClusters() {
  clusterPicks.clear();
  clusterMembers.clear();
  clusterOfAnno.clear();
}
function unwrapRow(row) {
  row.querySelectorAll('.dshAnnoUnderlineLayer').forEach(function(layer) {
    layer.remove();
  });
  if (row.classList) row.classList.remove('dshAnnoHasUnifiedLayer');
  row.querySelectorAll('.dshAnnoMarkUnified').forEach(function(mark) {
    mark.classList.remove('dshAnnoMarkUnified');
  });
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
    element.classList.remove(
        'dshAnnoMark', 'dshAnnoAtomic', 'dshAnnoMulti', 'dshAnnoNoteMark', 'dshAnnoMarkUnified');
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
var DECORATE_SKIP_SELECTOR = 'pre,.katex,math,svg,.' + OWN_CLASS;
function hasTokenShortcut(text) {
  return TOKEN_SHORTCUT_RE.test(text || '');
}
/** @returns {Text[]} */
function decoratableTextNodes(root) {
  if (!root) return [];
  if (root.nodeType === 1 && typeof root.closest === 'function' &&
      root.closest(DECORATE_SKIP_SELECTOR)) return [];
  var showMask = (NodeFilter.SHOW_ELEMENT || 1) | (NodeFilter.SHOW_TEXT || 4);
  var filterSkip = NodeFilter.FILTER_SKIP || 3;
  var sawElement = false;
  var walker = document.createTreeWalker(root, showMask, {
    acceptNode: function(node) {
      if (node.nodeType === 1) {
        sawElement = true;
        var el = /** @type {Element} */ (node);
        return typeof el.matches === 'function' && el.matches(DECORATE_SKIP_SELECTOR) ?
            NodeFilter.FILTER_REJECT :
            filterSkip;
      }
      if (node.nodeType === 3) {
        if (!node.nodeValue) return filterSkip;
        if (!sawElement && node.parentElement && node.parentElement !== root &&
            typeof node.parentElement.closest === 'function' &&
            node.parentElement.closest(DECORATE_SKIP_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
      return filterSkip;
    }
  });
  var nodes = [], node;
  while ((node = walker.nextNode())) {
    if (node.nodeType === 3) nodes.push(/** @type {Text} */ (node));
  }
  return nodes;
}
// An incremental host render can leave one visual line split across several
// adjacent text nodes. A `!n-m!` token spanning that boundary is invisible to a
// per-node pattern, so merge only the runs that actually hide one - merging
// adjacent text nodes keeps the rendered text byte-identical.
function mergeSplitTokens(root, skipShortcut) {
  // Cheap short circuit: rows without a canonical token have nothing to merge.
  if (!root || (!skipShortcut && !hasTokenShortcut(root.textContent))) return;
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
  if (!row || !hasTokenShortcut(row.textContent)) return;
  // Defense in depth: a row still receiving chunks is React-owned, and the
  // merge/replace below would strand the host's next update on a detached node.
  // Callers already skip such rows; a direct caller must not bypass that.
  if (isStreamingRow(row)) return;
  var attr = user ? 'data-dsh-anno-user-tag' : 'data-dsh-anno-reply';
  mergeSplitTokens(row, true);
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
  // Cheap short circuit: a Markdown container without a canonical token has
  // nothing to decorate, and this runs for every rendered user message per tick.
  if (!hasTokenShortcut(root.textContent)) return;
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
  var touchedMarkedDisplay = false;
  row.querySelectorAll('.katex-display[data-dsh-anno-formula-id]').forEach(function(element) {
    if (element.classList && element.classList.contains('dshAnnoMark'))
      touchedMarkedDisplay = true;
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
    if (element.classList && element.classList.contains('dshAnnoMark'))
      touchedMarkedDisplay = true;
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
  if (touchedMarkedDisplay) syncUnifiedUnderlines(row);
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
  syncUnifiedUnderlines(row);
}

/**
 * Pure geometry merger for unified dashed underlines.
 * - Rects sharing a `blockGroup` (e.g. Shiki tokens inside one `pre` / `.md-code-block`)
 *   collapse into one continuous segment at the bottom edge of the selected block area.
 * - Inline rects overlapping vertically (`a.top < b.bottom - 1 && b.top < a.bottom - 1`)
 *   collapse into one visual line at `max(bottom)` so prose + tall inline math share a
 *   single straight dashed underline.
 * @param {Array<{left: number, right: number, top: number, bottom: number, blockGroup?: string}>} rawRects
 * @returns {Array<{left: number, right: number, bottom: number}>}
 */
function mergeUnderlineRects(rawRects) {
  if (!Array.isArray(rawRects) || !rawRects.length) return [];
  var blockGroups = new Map();
  var inlineRects = [];
  for (var i = 0; i < rawRects.length; i++) {
    var rect = rawRects[i];
    if (!rect) continue;
    var left = Number(rect.left), right = Number(rect.right);
    var top = Number(rect.top), bottom = Number(rect.bottom);
    if (!Number.isFinite(left) || !Number.isFinite(right) ||
        !Number.isFinite(top) || !Number.isFinite(bottom)) continue;
    if (!(right > left) || !(bottom > top)) continue;
    if (rect.blockGroup) {
      var group = blockGroups.get(rect.blockGroup);
      if (!group) {
        blockGroups.set(rect.blockGroup, {left: left, right: right, top: top, bottom: bottom});
      } else {
        if (left < group.left) group.left = left;
        if (right > group.right) group.right = right;
        if (top < group.top) group.top = top;
        if (bottom > group.bottom) group.bottom = bottom;
      }
    } else {
      inlineRects.push({left: left, right: right, top: top, bottom: bottom});
    }
  }
  inlineRects.sort(function(a, b) {
    return (a.top - b.top) || (a.left - b.left);
  });
  var lines = [];
  for (var j = 0; j < inlineRects.length; j++) {
    var cur = inlineRects[j];
    var merged = null;
    for (var k = lines.length - 1; k >= 0; k--) {
      var line = lines[k];
      if (cur.top < line.bottom - 1 && line.top < cur.bottom - 1) {
        if (cur.left < line.left) line.left = cur.left;
        if (cur.right > line.right) line.right = cur.right;
        if (cur.top < line.top) line.top = cur.top;
        if (cur.bottom > line.bottom) line.bottom = cur.bottom;
        merged = line;
        break;
      }
    }
    if (!merged) {
      lines.push({left: cur.left, right: cur.right, top: cur.top, bottom: cur.bottom});
    }
  }
  // Transitive closure pass: a tall formula can bridge two previously disjoint fragments.
  if (lines.length > 1) {
    lines.sort(function(a, b) { return (a.top - b.top) || (a.left - b.left); });
    var collapsed = [lines[0]];
    for (var m = 1; m < lines.length; m++) {
      var prev = collapsed[collapsed.length - 1];
      var next = lines[m];
      if (next.top < prev.bottom - 1 && prev.top < next.bottom - 1) {
        if (next.left < prev.left) prev.left = next.left;
        if (next.right > prev.right) prev.right = next.right;
        if (next.top < prev.top) prev.top = next.top;
        if (next.bottom > prev.bottom) prev.bottom = next.bottom;
      } else {
        collapsed.push(next);
      }
    }
    lines = collapsed;
  }
  var combined = lines.slice();
  blockGroups.forEach(function(block) {
    combined.push(block);
  });
  combined.sort(function(a, b) {
    return (a.bottom - b.bottom) || (a.left - b.left);
  });
  return combined.map(function(seg) {
    return {left: seg.left, right: seg.right, bottom: seg.bottom};
  });
}

function isFormulaMark(mark) {
  if (!mark) return false;
  if (typeof mark.matches === 'function' && mark.matches('.katex,.katex-display')) return true;
  return typeof mark.closest === 'function' && !!mark.closest('.katex,.katex-display');
}

function codeBlockContainerOf(mark) {
  if (!mark || typeof mark.closest !== 'function') return null;
  return mark.closest('pre') || mark.closest('.md-code-block');
}

function directChildWithClass(parent, cls) {
  var children = parent && parent.children;
  if (!children) return null;
  for (var i = 0; i < children.length; i++) {
    var child = children[i];
    if (child && child.nodeType === 1 && child.classList && child.classList.contains(cls))
      return child;
  }
  return null;
}

function markBoundingBox(mark) {
  if (mark && typeof mark.matches === 'function' && mark.matches('.katex-display')) {
    // Plan 3b CSS Grid pins `.dshAnnoDisplayTags` in column 1 and `> .katex` in
    // column 2. Measure the formula column itself so the unified underline never
    // spans underneath the left-gutter badge.
    var hasGutter = (mark.classList && mark.classList.contains('dshAnnoFormulaHost')) ||
        !!directChildWithClass(mark, 'dshAnnoDisplayTags');
    if (hasGutter) {
      var inner = directChildWithClass(mark, 'katex');
      if (inner && typeof inner.getBoundingClientRect === 'function') {
        var innerBox = inner.getBoundingClientRect();
        if (innerBox && innerBox.width > 0 && innerBox.height > 0) return innerBox;
      }
    }
  }
  return mark && typeof mark.getBoundingClientRect === 'function' ?
      mark.getBoundingClientRect() : null;
}

function collectMarkRects(mark, blockGroup) {
  var out = [];
  var atomic = isFormulaMark(mark) ||
      (mark.classList && mark.classList.contains('dshAnnoAtomic'));
  if (!atomic && typeof mark.getClientRects === 'function') {
    var list = mark.getClientRects();
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r || !(r.width > 0) || !(r.height > 0)) continue;
      out.push(blockGroup ?
          {left: r.left, right: r.right, top: r.top, bottom: r.bottom, blockGroup: blockGroup} :
          {left: r.left, right: r.right, top: r.top, bottom: r.bottom});
    }
    if (out.length) return out;
  }
  var box = atomic ? markBoundingBox(mark) :
      (mark && typeof mark.getBoundingClientRect === 'function' ?
          mark.getBoundingClientRect() : null);
  if (box && box.width > 0 && box.height > 0) {
    out.push(blockGroup ?
        {left: box.left, right: box.right, top: box.top, bottom: box.bottom, blockGroup: blockGroup} :
        {left: box.left, right: box.right, top: box.top, bottom: box.bottom});
  }
  return out;
}

function syncUnifiedUnderlines(row) {
  if (!row || typeof row.querySelectorAll !== 'function') return;
  row.querySelectorAll('.dshAnnoUnderlineLayer').forEach(function(layer) {
    layer.remove();
  });
  row.querySelectorAll('.dshAnnoMarkUnified').forEach(function(mark) {
    mark.classList.remove('dshAnnoMarkUnified');
  });
  if (row.classList) row.classList.remove('dshAnnoHasUnifiedLayer');
  var marks = Array.from(row.querySelectorAll('.dshAnnoMark'));
  if (!marks.length || typeof row.getBoundingClientRect !== 'function') return;
  var rowRect = row.getBoundingClientRect();
  if (!rowRect || !(rowRect.width > 0) || !(rowRect.height > 0)) return;
  var groups = new Map();
  marks.forEach(function(mark) {
    var key = mark.getAttribute('data-dsh-anno-cluster') ||
        mark.getAttribute('data-dsh-anno-id') || '';
    if (!key) return;
    var list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(mark);
  });
  var blockIds = new Map();
  var blockSeq = 0;
  var allSegments = [];
  groups.forEach(function(groupMarks) {
    var needsUnified = groupMarks.some(function(mark) {
      return isFormulaMark(mark) || !!codeBlockContainerOf(mark);
    });
    if (!needsUnified) return;
    var rawRects = [];
    var isNoteGroup = groupMarks.some(function(mark) {
      return mark.classList && mark.classList.contains('dshAnnoNoteMark');
    });
    groupMarks.forEach(function(mark) {
      var container = codeBlockContainerOf(mark);
      var blockGroup = '';
      if (container) {
        blockGroup = blockIds.get(container) || '';
        if (!blockGroup) {
          blockGroup = 'block-' + (++blockSeq);
          blockIds.set(container, blockGroup);
        }
      }
      var rects = collectMarkRects(mark, blockGroup);
      for (var i = 0; i < rects.length; i++) rawRects.push(rects[i]);
    });
    var segments = mergeUnderlineRects(rawRects);
    if (!segments.length) return;
    groupMarks.forEach(function(mark) {
      if (mark.classList) mark.classList.add('dshAnnoMarkUnified');
    });
    for (var s = 0; s < segments.length; s++) {
      allSegments.push({seg: segments[s], note: isNoteGroup});
    }
  });
  if (!allSegments.length) return;
  if (row.classList) row.classList.add('dshAnnoHasUnifiedLayer');
  var layer = document.createElement('span');
  layer.className = OWN_CLASS + ' dshAnnoUnderlineLayer';
  layer.setAttribute('aria-hidden', 'true');
  for (var idx = 0; idx < allSegments.length; idx++) {
    var entry = allSegments[idx];
    var segEl = document.createElement('span');
    segEl.className = 'dshAnnoUnderlineSeg' + (entry.note ? ' dshAnnoNoteMark' : '');
    segEl.style.left = (entry.seg.left - rowRect.left) + 'px';
    segEl.style.top = (entry.seg.bottom - rowRect.top + 1) + 'px';
    segEl.style.width = Math.max(0, entry.seg.right - entry.seg.left) + 'px';
    layer.appendChild(segEl);
  }
  row.appendChild(layer);
}
