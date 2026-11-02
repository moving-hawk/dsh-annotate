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

// Code is copied verbatim: no ``` fence and no language marker, for a partial
// line just as for a whole block. The projection is shared by the clipboard and
// by the stored annotation quote, so copying a code block also yields plain
// text (the reference block stays readable because it is not fenced off).
//
// A list/quote container still needs a valid block structure, otherwise the
// copied Markdown would render as a broken list or an empty code block. The
// first line carries the full container prefix (`> 1. `); every continuation
// line carries the container's own part: a blockquote repeats `> ` on each
// line, a list item is indented by its marker width (`1. ` -> three spaces,
// `- ` -> two spaces).
function codeBlockContent(chain, body) {
  var open = '', continuation = '', container = false;
  for (var i = 0; i < (chain || []).length; i++) {
    var part = chain[i];
    if (part.kind === 'quote') {
      open += '> ';
      continuation += '> ';
      container = true;
    } else if (part.kind === 'li') {
      var marker = part.ordered ? '1. ' : '- ';
      open += marker;
      continuation += ' '.repeat(marker.length);
      container = true;
    }
  }
  if (!container) return String(body);
  var lines = String(body).split('\n');
  var out = [];
  for (var index = 0; index < lines.length; index++)
    out.push((index === 0 ? open : continuation) + lines[index]);
  return out.join('\n');
}

// ---------------------- DOM -> Markdown projection ----------------------
// The quote/copy projection is a small Markdown serializer. It only reads the
// selection's DOM context; buildTextMap's canonical text and offsets stay
// untouched, and anchor.exact keeps using the raw canonical slice. Code blocks
// are handled by codeBlockContent() above: verbatim bytes, no fence.
var INLINE_MARKERS = {
  STRONG: '**',
  B: '**',
  EM: '*',
  I: '*',
  DEL: '~~',
  S: '~~',
  STRIKE: '~~'
};

function longestBacktickRun(text) {
  var longest = 0, run = 0, value = String(text == null ? '' : text);
  for (var i = 0; i < value.length; i++) {
    if (value.charAt(i) === '`') {
      run += 1;
      if (run > longest) longest = run;
    } else
      run = 0;
  }
  return longest;
}

// Inline code needs one more backtick than the longest run inside it.
function inlineCodeFence(text) {
  return '`'.repeat(longestBacktickRun(text) + 1);
}

function inlineWraps(element, root) {
  var wraps = [], literal = false;
  for (var node = element; node && node !== root; node = node.parentElement) {
    var tag = node.tagName;
    if (tag === 'PRE') break;
    if (tag === 'CODE') {
      // Content inside inline code is literal: drop markers collected for
      // descendants, then keep wrapping the code element itself.
      if (!literal) {
        var ticks = inlineCodeFence(node.textContent || '');
        wraps = [{open: ticks, close: ticks}];
        literal = true;
      }
      continue;
    }
    if (tag === 'A') {
      var href = node.getAttribute && node.getAttribute('href');
      if (href) wraps.push({open: '[', close: '](' + href + ')'});
      continue;
    }
    if (literal) continue;
    var marker = INLINE_MARKERS[tag];
    if (marker) wraps.push({open: marker, close: marker});
  }
  return wraps.reverse();
}

// Block prefixes are assembled outermost-first: blockquote depth, then the
// nearest list item, then the nearest heading.
function blockChain(element, root) {
  var chain = [], listed = false, headed = false;
  for (var node = element; node && node !== root; node = node.parentElement) {
    var tag = node.tagName;
    if (tag === 'BLOCKQUOTE')
      chain.push({kind: 'quote'});
    else if (tag === 'LI' && !listed) {
      chain.push({
        kind: 'li',
        ordered: !!(node.parentElement && node.parentElement.tagName === 'OL')
      });
      listed = true;
    } else if (/^H[1-6]$/.test(tag) && !headed) {
      chain.push({kind: 'heading', level: Number(tag.charAt(1))});
      headed = true;
    }
  }
  return chain.reverse();
}

function blockPrefix(chain) {
  var out = '';
  for (var i = 0; i < chain.length; i++) {
    var part = chain[i];
    if (part.kind === 'quote')
      out += '> ';
    else if (part.kind === 'li')
      out += part.ordered ? '1. ' : '- ';
    else if (part.kind === 'heading')
      out += '#'.repeat(part.level) + ' ';
  }
  return out;
}

function blockContext(element, root) {
  var block = blockAncestor(element, root);
  var chain = blockChain(block, root);
  return {
    element: block,
    chain: chain,
    prefix: blockPrefix(chain),
    isListItem: !!block && block.tagName === 'LI',
    listParent: block && block.tagName === 'LI' ? block.parentElement : null
  };
}

function wrapKey(wraps) {
  var key = '';
  for (var i = 0; i < wraps.length; i++)
    key += wraps[i].open + '\u0000' + wraps[i].close + '\u0000';
  return key;
}

// Adjacent text with the same wrappers is merged so a single <strong> does not
// produce **a****b**; wrapping outside-in / closing inside-out keeps nesting.
function renderSegments(segments) {
  var runs = [];
  for (var i = 0; i < segments.length; i++) {
    var segment = segments[i];
    if (!segment.text) continue;
    var key = wrapKey(segment.wraps || []);
    var last = runs[runs.length - 1];
    if (last && last.key === key)
      last.text += segment.text;
    else
      runs.push({key: key, wraps: segment.wraps || [], text: segment.text});
  }
  var out = '';
  for (var j = 0; j < runs.length; j++) {
    var run = runs[j], open = '', close = '';
    for (var k = 0; k < run.wraps.length; k++) open += run.wraps[k].open;
    for (var m = run.wraps.length - 1; m >= 0; m--) close += run.wraps[m].close;
    out += open + run.text + close;
  }
  return out;
}

function blockSeparator(previous, next) {
  // Tight list items stay on consecutive lines; everything else is a
  // blank-line-separated Markdown block.
  if (previous.isListItem && next.isListItem && previous.listParent === next.listParent)
    return '\n';
  return '\n\n';
}

function selectionContent(map, start, end) {
  var root = map.root;
  var pieces = map.pieces.filter(function(piece) {
    return piece.end > start && piece.start < end;
  });
  var blocks = [], current = null, lastText = null;

  function ensureTextBlock(element) {
    var context = blockContext(element, root);
    if (current && current.kind === 'text' && current.element === context.element) return current;
    current = {
      kind: 'text',
      element: context.element,
      prefix: context.prefix,
      isListItem: context.isListItem,
      listParent: context.listParent,
      segments: []
    };
    blocks.push(current);
    return current;
  }

  for (var i = 0; i < pieces.length; i++) {
    var piece = pieces[i];
    var node = piece.node;
    var element = node.nodeType === 3 ? node.parentElement : node;
    if (!element) continue;
    var pre = element.closest ? element.closest('pre') : null;
    if (pre) {
      // Code is copied verbatim through the container-aware projection, never
      // through the inline serializer (see codeBlockContent()).
      if (!current || current.kind !== 'code' || current.pre !== pre) {
        var codeContext = blockContext(pre, root);
        current = {
          kind: 'code',
          pre: pre,
          chain: codeContext.chain,
          from: Math.max(start, piece.start),
          to: Math.min(end, piece.end)
        };
        blocks.push(current);
      } else {
        current.from = Math.min(current.from, Math.max(start, piece.start));
        current.to = Math.max(current.to, Math.min(end, piece.end));
      }
      lastText = null;
      continue;
    }
    if (piece.atomic) {
      var formula = map.raw.slice(piece.start, piece.end);
      if (/^\$\$\n/.test(formula)) {
        // A display formula is its own block; partial selection still copies
        // the complete TeX atom.
        var mathContext = blockContext(element, root);
        blocks.push({
          kind: 'text',
          element: mathContext.element,
          prefix: mathContext.prefix,
          isListItem: mathContext.isListItem,
          listParent: mathContext.listParent,
          segments: [{wraps: [], text: formula}]
        });
        current = null;
        lastText = null;
        continue;
      }
      var inlineBlock = ensureTextBlock(element);
      inlineBlock.segments.push({wraps: inlineWraps(element, root), text: formula});
      lastText = null;
      continue;
    }
    var block = ensureTextBlock(element);
    if (lastText && lastText.block === block && lastText.piece.end < piece.start) {
      // A <br> between two text nodes is a raw newline the pieces do not cover.
      var gap = map.raw.slice(lastText.piece.end, piece.start);
      if (gap.indexOf('\n') >= 0) block.segments.push({wraps: [], text: '\n'});
    }
    var from = Math.max(start, piece.start), to = Math.min(end, piece.end);
    var value = map.raw.slice(from, to);
    if (value) block.segments.push({wraps: inlineWraps(element, root), text: value});
    lastText = {piece: piece, block: block};
  }

  var rendered = [];
  for (var b = 0; b < blocks.length; b++) {
    var item = blocks[b];
    // Code keeps its authored bytes; only the list/quote container prefix is
    // re-applied line by line so the plain-text quote stays valid Markdown.
    if (item.kind === 'code') {
      var codeBody = map.raw.slice(item.from, item.to);
      if (!codeBody) continue;
      rendered.push({block: item, content: codeBlockContent(item.chain, codeBody)});
      continue;
    }
    var body = renderSegments(item.segments);
    if (!body) continue;
    rendered.push({block: item, content: item.prefix + body});
  }
  var out = '';
  for (var r = 0; r < rendered.length; r++) {
    if (r > 0) out += blockSeparator(rendered[r - 1].block, rendered[r].block);
    out += rendered[r].content;
  }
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
