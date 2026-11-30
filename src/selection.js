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

// ---------------------- DOM -> plain-text projection ----------------------
// The quote/copy projection keeps only formula delimiters ($ / $$). Every other
// Markdown decoration and block prefix is dropped, so copying prose or code
// yields plain text. buildTextMap's canonical text and offsets stay untouched.
function blockContext(element, root) {
  var block = blockAncestor(element, root);
  return {
    element: block,
    isListItem: !!block && block.tagName === 'LI',
    listParent: block && block.tagName === 'LI' ? block.parentElement : null
  };
}

function blockSeparator(previous, next) {
  // Tight list items stay on consecutive lines; everything else is a
  // blank-line-separated block.
  if (previous.isListItem && next.isListItem && previous.listParent === next.listParent)
    return '\n';
  return '\n\n';
}

// KaTeX renders its visible glyphs in .katex-html; the MathML copy is hidden
// and must not be compared against the DOM selection.
function formulaVisibleNode(node) {
  if (node && node.querySelector) {
    var html = node.querySelector('.katex-html');
    if (html) return html;
  }
  return node;
}

var ZERO = {
  quad:1, qquad:1, ';':1, ':':1, '!':1, '>':1, ' ':0, enspace:1, thinspace:1,
  medspace:1, thickspace:1, negthinspace:1, hfill:1, vfill:1, displaystyle:1,
  textstyle:1, scriptstyle:1, scriptscriptstyle:1, limits:1, nolimits:1,
  notag:1, nonumber:1, left:1, right:1, middle:1, big:1, Big:1, bigg:1, Bigg:1,
  bigl:1, bigr:1, Bigl:1, Bigr:1, biggl:1, biggr:1, Biggl:1, Biggr:1,
  phantom:1, hphantom:1, vphantom:1, color:1, 'newline':1, cr:1,
  hspace:1, mspace:1, kern:1, mkern:1, rule:1, smash:1, mathstrut:1,
  smallskip:1, medskip:1, bigskip:1, allowbreak:1, relax:1
};
var MULTI = {
  sin:1, cos:1, tan:1, cot:1, sec:1, csc:1, sinh:1, cosh:1, tanh:1,
  arcsin:1, arccos:1, arctan:1, log:1, ln:1, lg:1, lim:1, max:1, min:1,
  sup:1, inf:1, det:1, dim:1, ker:1, hom:1, arg:1, deg:1, gcd:1, Pr:1,
  exp:1, mod:1, bmod:1, pmod:1, limsup:1, liminf:1, varlimsup:1, varliminf:1
};
var LIMITS = {
  sum:1, prod:1, coprod:1, bigcup:1, bigcap:1, bigoplus:1, bigotimes:1,
  bigodot:1, biguplus:1, bigsqcup:1, bigvee:1, bigwedge:1, lim:1, max:1,
  min:1, sup:1, inf:1, det:1, Pr:1, gcd:1, limsup:1, liminf:1,
  varlimsup:1, varliminf:1
};
var SPACE_NAMES = {',':1, ':':1, ';':1, '!':1, ' ':1, quad:1, qquad:1, enspace:1, thinspace:1, medspace:1, thickspace:1, negthinspace:1};
var ACCENTS = {hat:1, widehat:1, tilde:1, widetilde:1, bar:1, overline:1, underline:1, vec:1, dot:1, ddot:1, overrightarrow:1, overleftarrow:1, overbrace:1, underbrace:1, check:1, breve:1, acute:1, grave:1};
var FONTS = {text:1, textnormal:1, mbox:1, hbox:1, textbf:1, textit:1, textrm:1, textsf:1, texttt:1, emph:1, mathrm:1, mathbf:1, mathit:1, mathbb:1, mathcal:1, mathscr:1, mathfrak:1, mathsf:1, mathtt:1, boldsymbol:1, bm:1, boxed:1, operatorname:1};
var TEXT_WRAP = {text:1, textnormal:1, mbox:1, hbox:1, textbf:1, textit:1, textrm:1, textsf:1, texttt:1, emph:1};

function parseTexAst(tex) {
  var n = tex.length, pos = 0;
  function isAlpha(c) { return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'; }
  function skip() { while (pos < n && /\s/.test(tex.charAt(pos))) pos++; }
  function leaf(start, end, width, cmd) { return {type:'leaf', start:start, end:end, width:width, cmd:cmd || ''}; }
  function invisible(start, end) { return {type:'leaf', start:start, end:end, width:0}; }
  function readCommand() {
    var start = pos; pos++;
    var name = '';
    if (pos < n && isAlpha(tex.charAt(pos))) {
      while (pos < n && isAlpha(tex.charAt(pos))) name += tex.charAt(pos++);
      if ((name === 'operatorname' || name === 'tag') && tex.charAt(pos) === '*') {
        name += '*';
        pos++;
      }
    } else if (pos < n) {
      name = tex.charAt(pos++);
    }
    return {start:start, end:pos, name:name};
  }
  function commandWidth(name) {
    if (name === ' ') return 1;
    if (name === '~') return 1;
    if (ZERO[name]) return 0;
    if (MULTI[name]) return name.length;
    if (name === 'not') return 0;
    if (SPACE_NAMES[name]) return 0;
    return 1;
  }
  function parseGroup(mode) {
    var start = pos; pos++;
    var content = parseSeq('}', mode);
    skip();
    if (tex.charAt(pos) === '}') pos++;
    return {type:'group', start:start, end:pos, content:content};
  }
  function parseArg(mode) {
    skip();
    if (pos >= n) return {type:'seq', start:pos, end:pos, children:[]};
    if (tex.charAt(pos) === '{') return parseGroup(mode);
    var atom = parseAtom(mode);
    return atom && !atom.control ? atom : {type:'seq', start:pos, end:pos, children:[]};
  }
  function parseBracedName() {
    skip();
    if (tex.charAt(pos) === '{') {
      var start = pos; pos++;
      var name = '';
      while (pos < n && tex.charAt(pos) !== '}') name += tex.charAt(pos++);
      if (tex.charAt(pos) === '}') pos++;
      return {name:name, start:start, end:pos};
    }
    return {name:'', start:pos, end:pos};
  }
  function attachScripts(base, mode) {
    var sub = null, sup = null, primes = [], forcedLimits = false, found = false;
    var subMark = -1, supMark = -1;
    while (true) {
      if (mode !== 'text') skip();
      if (tex.startsWith('\\limits', pos)) { forcedLimits = true; pos += 7; continue; }
      if (tex.startsWith('\\nolimits', pos)) { forcedLimits = false; pos += 9; continue; }
      var c = tex.charAt(pos);
      if (c === '_' || c === '^') {
        if (c === '_') subMark = pos; else supMark = pos;
        pos++;
        var arg = parseArg(mode);
        if (c === '_') sub = arg; else sup = arg;
        found = true;
        continue;
      }
      if (c === "'") {
        pos++;
        primes.push(leaf(pos - 1, pos, 1, "'"));
        found = true;
        continue;
      }
      break;
    }
    if (!found) return base;
    var isLimit = !!(base.cmd && LIMITS[base.cmd]) || forcedLimits;
    return {type:'scripts', start:base.start, end:pos, base:base, sub:sub, sup:sup,
            subMark:subMark, supMark:supMark, primes:primes, limits:isLimit};
  }
  function parseSequenceStop() {
    if (pos >= n) return 'eof';
    if (tex.charAt(pos) === '&') return 'cell';
    if (tex.startsWith('\\\\', pos)) return 'row';
    if (tex.startsWith('\\cr', pos)) return 'row';
    if (tex.startsWith('\\end', pos)) return 'end';
    if (tex.startsWith('\\right', pos)) return 'right';
    return null;
  }
  function parseSeq(stopChar, mode, envStop) {
    var children = [], start = pos, guard = 0;
    while (pos < n) {
      if (stopChar && tex.charAt(pos) === stopChar) break;
      if (envStop) {
        var why = parseSequenceStop();
        if (why) break;
      } else if (tex.charAt(pos) === '&' || tex.startsWith('\\\\', pos) ||
                 tex.startsWith('\\right', pos)) {
        break;
      }
      if (mode === 'text') {
        var ch = tex.charAt(pos);
        if (ch === ' ' || ch === '\u00a0' || ch === '~') { children.push(leaf(pos, pos + 1, 1, ' ')); pos++; guard = 0; continue; }
        if (ch === '\n' || ch === '\t' || ch === '\r') { pos++; continue; }
      } else {
        skip();
        if (pos >= n) break;
        if (stopChar && tex.charAt(pos) === stopChar) break;
        if (envStop) { if (parseSequenceStop()) break; }
        else if (tex.charAt(pos) === '&' || tex.startsWith('\\\\', pos) ||
                 tex.startsWith('\\right', pos)) break;
      }
      var before = pos;
      var atom = parseAtom(mode);
      if (!atom) { if (pos === before) pos++; guard++; if (guard > 10000) break; continue; }
      if (atom.control) break;
      atom = attachScripts(atom, mode);
      children.push(atom);
      guard = 0;
    }
    return {type:'seq', start:start, end:pos, children:children};
  }
  function parseEnvironment(cmd) {
    var envStart = cmd.start;
    var nameArg = parseBracedName();
    var envName = nameArg.name;
    skip();
    if (envName === 'array' || envName === 'alignedat' || envName === 'alignat') {
      if (tex.charAt(pos) === '{') parseBracedName();
    }
    var rows = [], cells = [], rowStart = pos, guard = 0;
    function finishRow() {
      var end = cells.length ? cells[cells.length - 1].end : rowStart;
      if (cells.length) rows.push({type:'row', start:rowStart, end:end, cells:cells});
      cells = [];
      rowStart = pos;
    }
    while (pos < n) {
      var before = pos;
      var cell = parseSeq(null, 'math', true);
      cells.push(cell);
      if (tex.startsWith('&', pos)) { pos++; continue; }
      if (tex.startsWith('\\\\', pos)) { pos += 2; skipOptionalRowGap(); finishRow(); continue; }
      if (tex.startsWith('\\cr', pos)) { pos += 3; finishRow(); continue; }
      if (tex.startsWith('\\end', pos)) {
        var endCmd = readCommand();
        var endName = parseBracedName();
        finishRow();
        var endPos = pos;
        return {type:'env', name:envName, start:envStart, end:endPos, rows:rows,
                endName:endName.name, endCmd:endCmd};
      }
      if (pos === before) pos++;
      if (++guard > 10000) break;
    }
    finishRow();
    return {type:'env', name:envName, start:envStart, end:pos, rows:rows};
  }
  function skipOptionalRowGap() {
    skip();
    if (tex.charAt(pos) === '[') {
      var close = tex.indexOf(']', pos);
      if (close > pos) pos = close + 1;
    }
  }
  function parseLeftRight(cmd) {
    skip();
    var left = parseDelimiter();
    var body = parseSeq(null, 'math', false);
    var right = null;
    if (tex.startsWith('\\right', pos)) {
      pos += 6;
      skip();
      right = parseDelimiter();
    }
    return {type:'leftright', start:cmd.start, end:pos, left:left, body:body, right:right};
  }
  function parseDelimiter() {
    skip();
    if (tex.charAt(pos) === '\\') {
      var c = readCommand();
      var width = c.name === '.' ? 0 : 1;
      return leaf(c.start, c.end, width, c.name);
    }
    var start = pos;
    if (pos < n) pos++;
    return leaf(start, pos, 1, '');
  }
  function parseAtom(mode) {
    skip();
    if (pos >= n) return null;
    var c = tex.charAt(pos);
    if (c === '{') return parseGroup(mode);
    if (c === '}' || c === '&') return null;
    if (c === '\u200b') { pos++; return null; }
    if (c === '~') { var s0 = pos; pos++; return leaf(s0, pos, 1, '~'); }
    if (c === '\\') {
      var cmd = readCommand();
      var name = cmd.name;
      if (name === '\\' || name === 'cr' || name === 'newline') return {control:'row', start:cmd.start, end:pos};
      if (name === 'end') { var e = parseBracedName(); return {control:'end', start:cmd.start, end:pos, name:e.name}; }
      if (name === 'right') return {control:'right', start:cmd.start, end:pos};
      if (name === 'begin') return parseEnvironment(cmd);
      if (name === 'left') return parseLeftRight(cmd);
      if (name === 'middle') { var mid = parseDelimiter(); mid.width = 1; return mid; }
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac' || name === 'binom' || name === 'dbinom' || name === 'tbinom') {
        var num = parseArg(mode), den = parseArg(mode);
        return {type:'frac', start:cmd.start, end:pos, num:num, den:den};
      }
      if (name === 'sqrt') {
        skip();
        var index = null;
        if (tex.charAt(pos) === '[') {
          var idxStart = pos; pos++;
          index = parseSeq(']', mode, false);
          if (tex.charAt(pos) === ']') pos++;
          index.start = idxStart; index.end = pos;
        }
        var body = parseArg(mode);
        return {type:'sqrt', start:cmd.start, end:pos, index:index, body:body};
      }
      if (name === 'overset' || name === 'underset' || name === 'stackrel') {
        var top = parseArg(mode), bottom = parseArg(mode);
        var modeName = name === 'overset' ? 'over' : name === 'underset' ? 'under' : 'over';
        return {type:'overunder', cmd:name, start:cmd.start, end:pos, mode:modeName,
                first:top, second:bottom};
      }
      if (TEXT_WRAP[name] || FONTS[name]) {
        var body2 = parseArg(name === 'operatorname' ? 'text' : (TEXT_WRAP[name] ? 'text' : mode));
        return {type:'wrap', start:cmd.start, end:pos, cmd:name, body:body2};
      }
      if (ACCENTS[name]) {
        var body3 = parseArg(mode);
        return {type:'wrap', start:cmd.start, end:pos, cmd:name, body:body3, accent:true};
      }
      if (name === 'color' || name === 'textcolor' || name === 'colorbox' || name === 'fcolorbox') {
        parseArg('text');
        if (name === 'textcolor' || name === 'colorbox' || name === 'fcolorbox') {
          var body4 = parseArg(mode);
          return {type:'wrap', start:cmd.start, end:pos, cmd:name, body:body4};
        }
        return {type:'seq', start:cmd.start, end:pos, children:[]};
      }
      if (name === 'tag' || name === 'tag*') {
        // The equation number is rendered outside the math layout and never
        // belongs to a copied sub-expression; consume its argument so it can
        // not shift the glyph mapping of later leaves.
        parseArg('text');
        return invisible(cmd.start, pos);
      }
      if (name === ' ' || name === '~') return leaf(cmd.start, pos, 1, name);
      if (name === 'phantom' || name === 'hphantom' || name === 'vphantom' || name === 'smash') {
        parseArg(mode);
        return invisible(cmd.start, pos);
      }
      if (name === 'hspace' || name === 'mspace' || name === 'kern' || name === 'mkern' || name === 'rule' || name === 'raisebox') {
        parseArg(mode);
        if (name === 'rule' || name === 'raisebox') parseArg(mode);
        return invisible(cmd.start, pos);
      }
      if (ZERO[name] || SPACE_NAMES[name] || name === 'limits' || name === 'nolimits') return invisible(cmd.start, pos);
      if (name === 'not') return invisible(cmd.start, pos);
      return leaf(cmd.start, pos, commandWidth(name), name);
    }
    var start = pos;
    pos++;
    return leaf(start, pos, 1, '');
  }
  var root = parseSeq(null, 'math', false);
  return root;
}

function collectTexLeaves(node, out) {
  if (!node) return out;
  node.leafFrom = out.length;
  switch (node.type) {
    case 'leaf': if (node.width > 0) out.push(node); break;
    case 'seq': node.children.forEach(function(c) { collectTexLeaves(c, out); }); break;
    case 'group': collectTexLeaves(node.content, out); break;
    case 'frac': collectTexLeaves(node.den, out); collectTexLeaves(node.num, out); break;
    case 'sqrt': if (node.index) collectTexLeaves(node.index, out); collectTexLeaves(node.body, out); break;
    case 'scripts':
      if (node.limits) { if (node.sub) collectTexLeaves(node.sub, out); collectTexLeaves(node.base, out); if (node.sup) collectTexLeaves(node.sup, out); }
      else { collectTexLeaves(node.base, out); if (node.sub) collectTexLeaves(node.sub, out); if (node.sup) collectTexLeaves(node.sup, out); }
      node.primes.forEach(function(p) { collectTexLeaves(p, out); });
      break;
    case 'overunder':
      if (node.mode === 'under') { collectTexLeaves(node.first, out); collectTexLeaves(node.second, out); }
      else { collectTexLeaves(node.second, out); collectTexLeaves(node.first, out); }
      break;
    case 'row': node.cells.forEach(function(cell) { collectTexLeaves(cell, out); }); break;
    case 'wrap': collectTexLeaves(node.body, out); break;
    case 'leftright':
      if (node.left) collectTexLeaves(node.left, out);
      collectTexLeaves(node.body, out);
      if (node.right) collectTexLeaves(node.right, out);
      break;
    case 'env': {
      var l = envDelims(node.name);
      node.genLeft = l.left ? generatedLeaf(node, l.left) : null;
      node.genRight = l.right ? generatedLeaf(node, l.right) : null;
      if (node.genLeft) out.push(node.genLeft);
      node.rows.forEach(function(row) { collectTexLeaves(row, out); });
      if (node.genRight) out.push(node.genRight);
      break;
    }
    default: break;
  }
  node.leafTo = out.length;
  node.leafCount = out.length - node.leafFrom;
  return out;
}
function generatedLeaf(env, ch) { return {type:'leaf', start:env.start, end:env.start, width:1, cmd:'', generated:true, char:ch}; }
function envDelims(name) {
  if (name === 'cases' || name === 'dcases' || name === 'rcases') return {left:'{', right:''};
  if (name === 'pmatrix') return {left:'(', right:')'};
  if (name === 'bmatrix') return {left:'[', right:']'};
  if (name === 'Bmatrix') return {left:'{', right:'}'};
  if (name === 'vmatrix') return {left:'|', right:'|'};
  if (name === 'Vmatrix') return {left:'‖', right:'‖'};
  return {left:'', right:''};
}
// KaTeX renders some commands as a glyph (or glyph run) that differs from the
// command spelling. The table is deliberately limited to single-leaf commands:
// structural commands (frac/sqrt/text/fonts/accents) are rebuilt from the parse
// tree, and an unknown leaf command fails closed instead of guessing.
var KATEX_GLYPHS = {
  int:'\u222b', iint:'\u222c', iiint:'\u222d', oint:'\u222e',
  sum:'\u2211', prod:'\u220f', coprod:'\u2210',
  bigcup:'\u22c3', bigcap:'\u22c2', bigoplus:'\u2a01', bigotimes:'\u2a02',
  bigodot:'\u2a00', biguplus:'\u2a04', bigsqcup:'\u2a06', bigvee:'\u22c1',
  bigwedge:'\u22c0', infty:'\u221e', partial:'\u2202', nabla:'\u2207',
  to:'\u2192', rightarrow:'\u2192', leftarrow:'\u2190', leftrightarrow:'\u2194',
  Rightarrow:'\u21d2', Leftarrow:'\u21d0', Leftrightarrow:'\u21d4', mapsto:'\u21a6',
  le:'\u2264', leq:'\u2264', ge:'\u2265', geq:'\u2265',
  // \neq / \ne render as a private-use overlay plus "="; the overlay is
  // filtered with the other invisible glyph marks before comparison.
  neq:'=', ne:'=', notin:'\u2208', approx:'\u2248', sim:'\u223c', simeq:'\u2243',
  equiv:'\u2261', propto:'\u221d', times:'\u00d7', div:'\u00f7', cdot:'\u22c5',
  pm:'\u00b1', mp:'\u2213', ast:'\u2217', star:'\u22c6', circ:'\u2218',
  bullet:'\u2219', cup:'\u222a', cap:'\u2229', subset:'\u2282', supset:'\u2283',
  subseteq:'\u2286', supseteq:'\u2287', in:'\u2208', ni:'\u220b', forall:'\u2200',
  exists:'\u2203', neg:'\u00ac', emptyset:'\u2205', varnothing:'\u2205',
  angle:'\u2220', perp:'\u22a5', parallel:'\u2225', mid:'\u2223', nmid:'\u2224',
  top:'\u22a4', bot:'\u22a5', ell:'\u2113', hbar:'\u210f', ldots:'\u2026',
  cdots:'\u22ef', dots:'\u2026', vdots:'\u22ee', ddots:'\u22f1', prime:'\u2032',
  langle:'\u27e8', rangle:'\u27e9', lfloor:'\u230a', rfloor:'\u230b',
  lceil:'\u2308', rceil:'\u2309', vert:'\u2223', Vert:'\u2225', lvert:'\u2223',
  rvert:'\u2223', lVert:'\u2225', rVert:'\u2225', backslash:'\\',
  setminus:'\u2216', colon:':', dagger:'\u2020', ddagger:'\u2021',
  S:'\u00a7', P:'\u00b6', copyright:'c', pounds:'\u00a3', degree:'\u00b0',
  mod:'mod', bmod:'mod',
  alpha:'\u03b1', beta:'\u03b2', gamma:'\u03b3', delta:'\u03b4',
  epsilon:'\u03f5', varepsilon:'\u03b5', zeta:'\u03b6', eta:'\u03b7',
  theta:'\u03b8', vartheta:'\u03d1', iota:'\u03b9', kappa:'\u03ba',
  lambda:'\u03bb', mu:'\u03bc', nu:'\u03bd', xi:'\u03be', omicron:'\u03bf',
  pi:'\u03c0', varpi:'\u03d6', rho:'\u03c1', varrho:'\u03f1', sigma:'\u03c3',
  varsigma:'\u03c2', tau:'\u03c4', upsilon:'\u03c5', phi:'\u03d5',
  varphi:'\u03c6', chi:'\u03c7', psi:'\u03c8', omega:'\u03c9',
  Gamma:'\u0393', Delta:'\u0394', Theta:'\u0398', Lambda:'\u039b', Xi:'\u039e',
  Pi:'\u03a0', Sigma:'\u03a3', Upsilon:'\u03a5', Phi:'\u03a6', Psi:'\u03a8',
  Omega:'\u03a9'
};
var SINGLE_CMD_GLYPHS = {
  '{':'{', '}':'}', '%':'%', '$':'$', '&':'&', '#':'#', '_':'_', '|':'\u2016'
};

function invisibleKatexGlyph(ch) {
  if (ch === '\u200b') return true;
  var code = ch.charCodeAt(0);
  return (code >= 0xe000 && code <= 0xf8ff) || (code >= 0x0300 && code <= 0x036f) ||
      (code >= 0x20d0 && code <= 0x20ff) || (code >= 0xfe00 && code <= 0xfe0f);
}

function normalizeGlyph(value) {
  var out = '';
  for (var i = 0; i < value.length; i++) {
    var ch = value.charAt(i);
    if (ch === '\u00a0') { out += ' '; continue; }
    if (invisibleKatexGlyph(ch)) continue;
    out += ch;
  }
  return out;
}

function expectedLeafGlyph(tex, leaf) {
  if (leaf.generated) return leaf.char;
  if (leaf.cmd) {
    if (leaf.cmd === "'") return '\u2032';
    if (leaf.cmd === ' ' || leaf.cmd === '~') return ' ';
    if (KATEX_GLYPHS[leaf.cmd] !== undefined) return KATEX_GLYPHS[leaf.cmd];
    if (MULTI[leaf.cmd]) return leaf.cmd;
    if (leaf.cmd.length === 1 && SINGLE_CMD_GLYPHS[leaf.cmd])
      return SINGLE_CMD_GLYPHS[leaf.cmd];
    return null;
  }
  var raw = tex.slice(leaf.start, leaf.end);
  if (raw.length !== 1) return null;
  if (raw === '-') return '\u2212';
  if (raw === '*') return '\u2217';
  if (raw === '~') return '\u00a0';
  return raw;
}

// Attach the real visible glyph and its width to every leaf. Returns false when
// a leaf cannot be verified against KaTeX's output; callers then refuse to
// pretend a partial copy mapped correctly.
function prepareTexLeaves(tex, leaves) {
  for (var i = 0; i < leaves.length; i++) {
    var leaf = leaves[i];
    leaf.leafIndex = i;
    var glyph = expectedLeafGlyph(tex, leaf);
    if (glyph == null) return false;
    leaf.glyph = normalizeGlyph(glyph);
    leaf.glyphWidth = leaf.glyph.length;
    if (!leaf.glyphWidth) return false;
    var before = tex.slice(0, leaf.start);
    var not = /\\not\s*$/.exec(before);
    if (not) leaf.copyStart = leaf.start - not[0].length;
  }
  return true;
}

function markTexLeaves(leaves, selectedChars) {
  var flags = [], at = 0;
  for (var i = 0; i < leaves.length; i++) {
    var width = leaves[i].glyphWidth || leaves[i].width, hit = false;
    for (var c = at; c < at + width; c++) if (selectedChars[c]) { hit = true; break; }
    flags.push(hit);
    at += width;
  }
  return flags;
}

function leafSource(leaf, tex) {
  if (leaf.generated) return '';
  var start = leaf.copyStart == null ? leaf.start : leaf.copyStart;
  return tex.slice(start, leaf.end);
}

// Rebuild the selected source from the parse tree. Only complete subtrees keep
// their original slice; anything partial is reconstructed around the selected
// children, so a gap between two selected leaves never pulls unselected source
// (including `&` and row breaks) into the result.
function extractTexSelection(ast, leaves, tex, flags) {
  var total = leaves.length, selected = 0, prefix = [0];
  for (var i = 0; i < total; i++) {
    if (flags[i]) selected++;
    prefix.push(selected);
  }
  if (!selected || selected === total) return null;
  function count(node) { return node && node.leafCount ? prefix[node.leafTo] - prefix[node.leafFrom] : 0; }
  function isFull(node) { return !!node && node.leafCount > 0 && count(node) === node.leafCount; }
  function source(node) { return tex.slice(node.start, node.end); }
  function concat(items) {
    var out = '', lastTo = -1;
    for (var n = 0; n < items.length; n++) {
      var item = items[n];
      if (!item || !item.text) continue;
      if (out) {
        if (item.leafFrom > lastTo) out += ' ';
        else if (/\\[a-zA-Z]+$/.test(out) && /^[a-zA-Z]/.test(item.text)) out += ' ';
      }
      out += item.text;
      lastTo = item.leafTo;
    }
    return out;
  }
  function children(items) {
    var parts = [];
    for (var n = 0; n < items.length; n++) {
      var child = items[n];
      if (!child || !child.leafCount) continue;
      var text = fragment(child);
      if (!text) continue;
      parts.push({text:text, leafFrom:child.leafFrom, leafTo:child.leafTo});
    }
    return concat(parts);
  }
  function envFragment(node) {
    var rows = [], cellCount = 0;
    node.rows.forEach(function(row) {
      var cells = [];
      row.cells.forEach(function(cell, col) {
        if (!count(cell)) return;
        var text = fragment(cell);
        if (!text) return;
        cells.push({col:col, text:text});
        cellCount += 1;
      });
      if (cells.length) rows.push(cells);
    });
    if (!cellCount) return null;
    if (rows.length === 1 && cellCount === 1) return rows[0][0].text;
    // array/alignedat/alignat need a column specification that the parse tree
    // does not retain; refusing is safer than emitting an invalid environment.
    if (node.name === 'array' || node.name === 'alignedat' || node.name === 'alignat')
      return null;
    var lines = rows.map(function(cells) {
      var maxCol = cells[cells.length - 1].col, values = [];
      for (var colIndex = 0; colIndex <= maxCol; colIndex++) values.push('');
      cells.forEach(function(cell) { values[cell.col] = cell.text.trim(); });
      return values.join(' & ').trim();
    });
    return '\\begin{' + node.name + '} ' + lines.join(' \\\\ ') + ' \\end{' + node.name + '}';
  }
  function fragment(node) {
    if (!node || !node.leafCount || !count(node)) return null;
    if (node.type !== 'env' && node.type !== 'group' && isFull(node)) return source(node);
    switch (node.type) {
      case 'leaf': return leafSource(node, tex);
      case 'seq': return children(node.children || []);
      case 'group':
        // The braces are syntax, not part of the copied expression; callers
        // that need grouping (scripts/fracs) add their own delimiters.
        return isFull(node) && node.content ?
            tex.slice(node.content.start, node.content.end).trim() :
            children(node.content ? node.content.children || [] : []);
      case 'frac': {
        var num = fragment(node.num) || '', den = fragment(node.den) || '';
        if (num && den) return '\\frac{' + num + '}{' + den + '}';
        return num || den || null;
      }
      case 'sqrt': {
        var index = node.index ? fragment(node.index) : '';
        var body = fragment(node.body) || '';
        if (!body) return index || null;
        if (index && isFull(node.index) && isFull(node.body))
          return '\\sqrt[' + index + ']{' + body + '}';
        return body;
      }
      case 'scripts': {
        var base = fragment(node.base) || '';
        var sub = node.sub ? fragment(node.sub) : null;
        var sup = node.sup ? fragment(node.sup) : null;
        var primes = '';
        (node.primes || []).forEach(function(prime) {
          if (prime.leafIndex != null && flags[prime.leafIndex]) primes += leafSource(prime, tex);
        });
        if (!base) {
          if (sub && sup) return '{}_{' + sub + '}^{' + sup + '}';
          return sub || sup || primes || null;
        }
        if (primes) base += primes;
        if (sub) base += '_{' + sub + '}';
        if (sup) base += '^{' + sup + '}';
        return base;
      }
      case 'wrap': {
        var wrapped = fragment(node.body);
        return wrapped ? '\\' + node.cmd + '{' + wrapped + '}' : null;
      }
      case 'overunder': {
        var first = fragment(node.first), second = fragment(node.second);
        if (first && second && node.cmd)
          return '\\' + node.cmd + '{' + first + '}{' + second + '}';
        return first || second || null;
      }
      case 'leftright': {
        var left = node.left && count(node.left) ? leafSource(node.left, tex) : '';
        var right = node.right && count(node.right) ? leafSource(node.right, tex) : '';
        var inner = fragment(node.body) || '';
        if (inner && left && right)
          return '\\left' + left + inner + '\\right' + right;
        if (inner) return (left || '') + inner + (right || '');
        return left || right || null;
      }
      case 'env':
        if (isFull(node)) return source(node);
        return envFragment(node);
      case 'row':
        return children(node.cells || []);
      default:
        return null;
    }
  }
  var out = fragment(ast);
  return out ? out.trim() : null;
}

// Only display math (.katex-display) supports fragment copying; inline math
// stays one atomic `$...$` atom.
function isDisplayFormula(node) {
  if (!node) return false;
  if (node.matches && node.matches('.katex-display')) return true;
  return !!(node.closest && node.closest('.katex-display'));
}

// KaTeX 0.18 labels the equation number `katex-tag`; older releases used
// `tag`. Both sit inside .katex-html and are not part of the math expression.
var KATEX_TEXT_SKIP =
    '.katex-mathml,.tag,.katex-tag,.strut,.frac-line,.pstrut,.accent-body,.nulldelimiter';

// KaTeX's visible text nodes in DOM order. MathML, struts, fraction rules and
// accent glyphs contribute no selectable source characters.
function elementHasClass(element, name) {
  if (!element) return false;
  if (element.classList && element.classList.contains) return element.classList.contains(name);
  return (' ' + String(element.className || '') + ' ').indexOf(' ' + name + ' ') >= 0;
}

function firstElementByClass(element, name) {
  if (!element) return null;
  var children = element.children || [];
  for (var i = 0; i < children.length; i++) {
    if (elementHasClass(children[i], name)) return children[i];
    var hit = firstElementByClass(children[i], name);
    if (hit) return hit;
  }
  return null;
}

// KaTeX lays a table out column-major. Walk it row-major so the visible stream
// matches the TeX source order and one visual row maps to one source row.
function collectTableTextNodes(table, out) {
  var children = table.children || [], columns = [];
  for (var i = 0; i < children.length; i++) {
    if (/\bcol-align-/.test(String(children[i].className || '')) ||
        elementHasClass(children[i], 'col-align-l') ||
        elementHasClass(children[i], 'col-align-c') ||
        elementHasClass(children[i], 'col-align-r'))
      columns.push(children[i]);
  }
  if (!columns.length) return false;
  var rowLists = [];
  for (var c = 0; c < columns.length; c++) {
    var list = firstElementByClass(columns[c], 'vlist');
    rowLists.push(list && list.children ? list.children : []);
  }
  var maxRows = 0;
  for (var r = 0; r < rowLists.length; r++)
    maxRows = Math.max(maxRows, rowLists[r].length);
  for (var row = 0; row < maxRows; row++) {
    for (var col = 0; col < rowLists.length; col++) {
      if (rowLists[col][row]) collectKatexTextNodes(rowLists[col][row], out);
    }
  }
  return true;
}

function collectKatexTextNodes(element, out) {
  if (!element) return;
  if (element.nodeType === 3) {
    out.push(element);
    return;
  }
  if (element.nodeType !== 1) return;
  if (element.matches && element.matches(KATEX_TEXT_SKIP)) return;
  if (element.matches && element.matches('.mtable') && collectTableTextNodes(element, out)) return;
  for (var child = element.firstChild; child; child = child.nextSibling)
    collectKatexTextNodes(child, out);
}

function rangeTouchesNode(range, node) {
  if (range.intersectsNode) {
    try {
      return range.intersectsNode(node);
    } catch (_) {
    }
  }
  if (!range.startContainer || !range.endContainer) return true;
  var start = range.startContainer;
  var end = range.endContainer;
  while (start) {
    if (start === node) return true;
    start = start.parentElement || start.parentNode;
  }
  while (end) {
    if (end === node) return true;
    end = end.parentElement || end.parentNode;
  }
  return true;
}

function rectsOverlap(a, b) {
  for (var i = 0; i < a.length; i++) {
    for (var j = 0; j < b.length; j++) {
      if (a[i].left < b[j].right && b[j].left < a[i].right &&
          a[i].top < b[j].bottom && b[j].top < a[i].bottom)
        return true;
    }
  }
  return false;
}

function textNodeRects(node) {
  if (typeof document === 'undefined' || !document.createRange) return null;
  try {
    var probe = document.createRange();
    probe.selectNodeContents(node);
    return probe.getClientRects ? probe.getClientRects() : [probe.getBoundingClientRect()];
  } catch (_) {
    return null;
  }
}

// Turn the browser Range into a per-character selection mask over the flattened
// visible text. When layout is available, a text node whose glyphs do not touch
// the selected rectangles is ignored: KaTeX tables are column-major in the DOM,
// so a row-wise drag would otherwise pull in cells from other rows.
function selectedKatexCharacters(html, range) {
  var nodes = [], chars = [], flags = [], rects;
  collectKatexTextNodes(html, nodes);
  try {
    rects = range.getClientRects ? range.getClientRects() : null;
  } catch (_) {
    rects = null;
  }
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i];
    var value = String(node.nodeValue == null ? '' : node.nodeValue);
    var clean = '', map = [];
    for (var c = 0; c < value.length; c++) {
      if (invisibleKatexGlyph(value.charAt(c))) continue;
      clean += value.charAt(c);
      map.push(c);
    }
    var base = chars.length;
    for (var k = 0; k < clean.length; k++) {
      chars.push(clean.charAt(k));
      flags.push(false);
    }
    if (!clean || !rangeTouchesNode(range, node)) continue;
    if (rects && rects.length) {
      var glyphs = textNodeRects(node);
      if (glyphs && glyphs.length && !rectsOverlap(rects, glyphs)) continue;
    }
    var from = range.startContainer === node ? range.startOffset : 0;
    var to = range.endContainer === node ? range.endOffset : value.length;
    for (var j = 0; j < map.length; j++) {
      if (map[j] >= from && map[j] < to) flags[base + j] = true;
    }
  }
  return {chars: chars, flags: flags};
}

// A display formula's selected visible glyphs are mapped back to its KaTeX TeX
// source. Inline math stays one atomic `$...$` atom. null means "keep the whole
// formula"; `meta.mathUnsupported` distinguishes a real mapping refusal from a
// whole-formula selection so the copy entry can tell the user.
function partialFormulaText(node, range, meta) {
  if (!node || !range || !isDisplayFormula(node)) return null;
  var insideStart = node.contains && node.contains(range.startContainer);
  var insideEnd = node.contains && node.contains(range.endContainer);
  if (!insideStart && !insideEnd) return null;
  function unsupported() {
    if (meta) meta.mathUnsupported = true;
    return null;
  }
  var source = node.querySelector && node.querySelector('annotation[encoding="application/x-tex"]');
  if (!source) return unsupported();
  var tex = String(source.textContent == null ? '' : source.textContent).trim();
  if (!tex) return unsupported();
  var ast, leaves = [];
  try {
    ast = parseTexAst(tex);
    collectTexLeaves(ast, leaves);
  } catch (_) {
    return unsupported();
  }
  if (!leaves.length || !prepareTexLeaves(tex, leaves)) return unsupported();
  var picked = selectedKatexCharacters(formulaVisibleNode(node), range);
  if (!picked) return unsupported();
  var total = 0;
  for (var i = 0; i < leaves.length; i++) total += leaves[i].glyphWidth;
  // The mapping is only trusted when every glyph matches the parse leaf it is
  // assigned to; an equal character count alone is not evidence.
  if (picked.chars.length !== total) return unsupported();
  var at = 0;
  for (var j = 0; j < leaves.length; j++) {
    var glyph = leaves[j].glyph;
    if (picked.chars.slice(at, at + glyph.length).join('') !== glyph) return unsupported();
    at += leaves[j].glyphWidth;
  }
  var flags = markTexLeaves(leaves, picked.flags);
  var chosen = 0;
  for (var k = 0; k < flags.length; k++) if (flags[k]) chosen++;
  if (!chosen) return unsupported();
  if (chosen === flags.length) return null;
  var latex;
  try {
    latex = extractTexSelection(ast, leaves, tex, flags);
  } catch (_) {
    latex = null;
  }
  return latex == null ? unsupported() : latex;
}

function selectionContent(map, start, end, range, meta) {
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
      isListItem: context.isListItem,
      listParent: context.listParent,
      parts: []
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
      // Code keeps its authored bytes; no fence, language or list/quote prefix.
      if (!current || current.kind !== 'code' || current.pre !== pre) {
        current = {
          kind: 'code',
          pre: pre,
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
      var partial = partialFormulaText(node, range, meta);
      if (partial != null) formula = partial;
      if (/^\$\$\n/.test(formula)) {
        // A display formula is its own block; a partial selection contributes
        // only its selected fragment, handled above.
        var mathContext = blockContext(element, root);
        blocks.push({
          kind: 'text',
          element: mathContext.element,
          isListItem: mathContext.isListItem,
          listParent: mathContext.listParent,
          parts: [formula]
        });
        current = null;
        lastText = null;
        continue;
      }
      ensureTextBlock(element).parts.push(formula);
      lastText = null;
      continue;
    }
    var block = ensureTextBlock(element);
    if (lastText && lastText.block === block && lastText.piece.end < piece.start) {
      // A <br> between two text nodes is a raw newline the pieces do not cover.
      var gap = map.raw.slice(lastText.piece.end, piece.start);
      if (gap.indexOf('\n') >= 0) block.parts.push('\n');
    }
    var from = Math.max(start, piece.start), to = Math.min(end, piece.end);
    var value = map.raw.slice(from, to);
    if (value) block.parts.push(value);
    lastText = {piece: piece, block: block};
  }

  var rendered = [];
  for (var b = 0; b < blocks.length; b++) {
    var item = blocks[b];
    var body = item.kind === 'code' ? map.raw.slice(item.from, item.to) : item.parts.join('');
    if (!body) continue;
    rendered.push({block: item, content: body});
  }
  var out = '';
  for (var r = 0; r < rendered.length; r++) {
    if (r > 0) out += blockSeparator(rendered[r - 1].block, rendered[r].block);
    out += rendered[r].content;
  }
  return out.trim();
}

function anchorFromRange(row, range, meta) {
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
    quote: selectionContent(map, rawStart, rawEnd, range, meta),
    exact: map.raw.slice(rawStart, rawEnd),
    prefix: map.text.slice(Math.max(0, start - 30), start),
    suffix: map.text.slice(end, end + 30),
    offset: start,
    blockIndex: 0,
    heading: ''
  };
}
