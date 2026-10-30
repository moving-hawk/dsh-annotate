// Projection uses one atom per formula, and text nodes for prose/code.
// Canonical offsets collapse whitespace; exact/copy content never does.
var BLOCK_TAGS = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,pre,div';
var SKIP_SELECTOR =
    'svg,textarea,[contenteditable],button,[data-text-interaction-exclude],.katex-mathml,.dshAnnoTag,.dshAnnoBar,.dshAnnoEditor,.dshAnnoDock,.dshAnnoTip';

function blockAncestor(element, root) {
  while (element && element !== root) {
    if (element.matches && element.matches(BLOCK_TAGS)) return element;
    element = element.parentElement;
  }
  return root;
}

function formulaText(element) {
  var source = element.querySelector('annotation[encoding="application/x-tex"]');
  if (!source) return null;
  var tex = source.textContent.trim();
  return element.matches('.katex-display') || element.closest('.katex-display') ?
      '$$\n' + tex + '\n$$' :
      '$' + tex + '$';
}

function buildTextMap(root) {
  var pieces = [], byNode = new Map(), raw = '', previousBlock = null;
  function append(node, value, atomic) {
    var block = blockAncestor(node.nodeType === 3 ? node.parentElement : node, root);
    if (previousBlock && block !== previousBlock && !raw.endsWith('\n')) raw += '\n';
    var piece = {node: node, start: raw.length, end: raw.length + value.length, atomic: !!atomic};
    raw += value;
    pieces.push(piece);
    byNode.set(node, piece);
    previousBlock = block;
  }
  function visit(node) {
    if (node.nodeType === 3) {
      if (node.nodeValue) append(node, node.nodeValue, false);
      return;
    }
    if (node.nodeType !== 1 || node.matches(SKIP_SELECTOR)) return;
    if (node.matches('.katex-display,.katex')) {
      var tex = formulaText(node);
      if (tex) append(node, tex, true);
      return;
    }
    if (node.tagName === 'BR') {
      raw += '\n';
      return;
    }
    if (node.tagName === 'PRE') {
      var code = node.querySelector('code');
      if (code) {
        visit(code);
        return;
      }
    }
    for (var child = node.firstChild; child; child = child.nextSibling) visit(child);
  }
  visit(root);
  var chars = [], offsets = [], space = false;
  for (var i = 0; i < raw.length; i++) {
    if (/\s/.test(raw[i])) {
      if (space) continue;
      chars.push(' ');
      offsets.push(i);
      space = true;
    } else {
      chars.push(raw[i]);
      offsets.push(i);
      space = false;
    }
  }
  return {root: root, pieces: pieces, byNode: byNode, raw: raw, text: chars.join(''), map: offsets};
}

// Lower-bound is intentional: a DOM end boundary is exclusive, including EOF.
function normIndexFromRaw(map, rawOffset) {
  var lo = 0, hi = map.map.length;
  while (lo < hi) {
    var mid = (lo + hi) >> 1;
    if (map.map[mid] < rawOffset)
      lo = mid + 1;
    else
      hi = mid;
  }
  return lo;
}

function resolveInMap(map, anchor) {
  var quote = normalizeText(anchor && (anchor.exact || anchor.quote));
  if (!quote) return null;
  var hits = findAll(map.text, quote);
  if (!hits.length) return null;
  var target = typeof anchor.offset === 'number' ? anchor.offset : -1;
  var prefix = normalizeText(anchor.prefix), suffix = normalizeText(anchor.suffix);
  var ranked =
      hits.map(function(at) {
            var context = 0;
            if (prefix && !map.text.slice(0, at).trimEnd().endsWith(prefix)) context++;
            if (suffix && !map.text.slice(at + quote.length).trimStart().startsWith(suffix))
              context++;
            return {at: at, context: context, distance: target < 0 ? 0 : Math.abs(at - target)};
          })
          .sort(function(a, b) {
            return a.context - b.context || a.distance - b.distance;
          });
  if (ranked.length > 1 && ranked[0].context === ranked[1].context &&
      ranked[0].distance === ranked[1].distance)
    return null;
  if (ranked.length > 1 && ranked[0].context > 0 && ranked[0].distance > 0) return null;
  return {start: ranked[0].at, end: ranked[0].at + quote.length};
}

function rawFromBoundary(map, range, isStart) {
  var container = isStart ? range.startContainer : range.endContainer;
  var offset = isStart ? range.startOffset : range.endOffset;
  var direct = map.byNode.get(container);
  if (direct && !direct.atomic) return direct.start + Math.min(offset, container.nodeValue.length);
  for (var i = 0; i < map.pieces.length; i++) {
    var atom = map.pieces[i];
    if (atom.atomic && (atom.node === container || atom.node.contains(container)))
      return isStart ? atom.start : atom.end;
  }
  var pieces = isStart ? map.pieces : map.pieces.slice().reverse();
  for (var j = 0; j < pieces.length; j++) {
    var piece = pieces[j];
    try {
      if (range.intersectsNode(piece.node)) return isStart ? piece.start : piece.end;
    } catch (_) {
    }
  }
  return -1;
}

function codeFence(text, language) {
  var matches = String(text).match(/`+/g) || [];
  var length = Math.max(3, matches.reduce(function(n, run) {
    return Math.max(n, run.length + 1);
  }, 3));
  var fence = '`'.repeat(length);
  return fence + (language || '') + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence;
}

function codeLanguage(pre) {
  var code = pre.querySelector('code');
  var match = code && /(?:language|lang)-([^\s]+)/.exec(code.className || '');
  if (match) return match[1];
  var language = pre.getAttribute('data-language') || pre.getAttribute('data-lang');
  if (!language) {
    var block = pre.closest('.md-code-block');
    var info =
        block && block.querySelector('[data-code-block-banner] > [data-text-interaction-exclude]');
    language = info && info.textContent;
  }
  var token = /^[\w.+#-]+/.exec(String(language || '').trim());
  return token ? token[0] : '';
}

function selectionContent(map, start, end) {
  var out = '', cursor = start;
  var touched = map.pieces.filter(function(p) {
    return p.end > start && p.start < end;
  });
  var codeGroups = new Map();
  touched.forEach(function(p) {
    var el = p.node.nodeType === 3 ? p.node.parentElement : p.node;
    var pre = el.closest('pre');
    if (pre) {
      var group = codeGroups.get(pre);
      if (!group) {
        group = {start: p.start, end: p.end};
        codeGroups.set(pre, group);
      }
      group.end = p.end;
    }
  });
  codeGroups.forEach(function(group, pre) {
    if (group.start > cursor) out += map.raw.slice(cursor, Math.min(end, group.start));
    var from = Math.max(start, group.start), to = Math.min(end, group.end);
    if (out && !out.endsWith('\n')) out += '\n';
    out += codeFence(map.raw.slice(from, to), codeLanguage(pre)) + '\n';
    cursor = to;
  });
  out += map.raw.slice(cursor, end);
  return out.trim();
}

function anchorFromRange(row, range) {
  var map = buildTextMap(row);
  var rawStart = rawFromBoundary(map, range, true), rawEnd = rawFromBoundary(map, range, false);
  if (rawStart < 0 || rawEnd <= rawStart) return null;
  var selectedCode = map.pieces.some(function(p) {
    var element = p.node.nodeType === 3 ? p.node.parentElement : p.node;
    return p.end > rawStart && p.start < rawEnd && element.closest('pre');
  });
  if (!selectedCode) {
    while (rawStart < rawEnd && /\s/.test(map.raw[rawStart])) rawStart++;
    while (rawEnd > rawStart && /\s/.test(map.raw[rawEnd - 1])) rawEnd--;
  }
  if (rawEnd <= rawStart) return null;
  var start = normIndexFromRaw(map, rawStart), end = normIndexFromRaw(map, rawEnd);
  var touched = map.pieces.filter(function(p) {
    return p.end > rawStart && p.start < rawEnd;
  });
  var hasMath = touched.some(function(p) {
    return p.atomic;
  });
  var hasCode = touched.some(function(p) {
    return (p.node.nodeType === 3 ? p.node.parentElement : p.node).closest('pre');
  });
  return {
    kind: hasMath ? 'math' :
        hasCode   ? 'code' :
                    'text',
    messageKey: row.getAttribute('data-chat-node-key') || '',
    sourceTurn: Number(row.getAttribute('data-chat-turn')) || 0,
    role: 'assistant',
    quote: selectionContent(map, rawStart, rawEnd),
    exact: map.raw.slice(rawStart, rawEnd),
    prefix: map.text.slice(Math.max(0, start - 30), start),
    suffix: map.text.slice(end, end + 30),
    offset: start,
    blockIndex: 0,
    heading: ''
  };
}
