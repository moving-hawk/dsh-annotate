// Quiet reading chrome; all colors follow the host theme.
var STYLE_SHEET = `
body { --dshAnnoAccent: #2d99ff;
  --dshAnnoFormula: #0891b2; }
@supports (color: light-dark(#000, #fff)) {
  body { --dshAnnoFormula: light-dark(#0891b2, #38bdf8); }
}
body[data-ds-dark-theme] { --dshAnnoFormula: #38bdf8; }
[data-dsh-annotate], [data-dsh-annotate] * { box-sizing: border-box; }
.dshAnnoMark { border-bottom: 1.5px dashed var(--dshAnnoAccent); cursor: pointer; }
.dshAnnoMark:hover { background: color-mix(in srgb, var(--dshAnnoAccent) 12%, transparent); }
/* An annotated formula gets one straight dashed underline at its lowest edge,
   matching the prose visual language. A baseline border on a KaTeX subtree is
   painted per glyph box, so a fraction's numerator, denominator and scripts
   receive mismatched short strokes; the outer .katex instead becomes a single
   inline-block whose bottom edge sits below the whole formula box, and ::after
   draws that one continuous line. No background/outline/inset shadow remains. */
.dshAnnoMark.dshAnnoAtomic.katex { display: inline-block; position: relative;
  border-bottom: 0; text-decoration: none; background: transparent; outline: none; }
.dshAnnoMark.dshAnnoAtomic.katex::after { content: ''; position: absolute;
  left: 0; right: 0; bottom: -2px;
  border-bottom: 1.5px dashed var(--dshAnnoAccent); pointer-events: none; }
.dshAnnoMark.dshAnnoAtomic.katex:hover {
  background: color-mix(in srgb, var(--dshAnnoAccent) 12%, transparent); border-radius: 3px; }
/* DSH hosts set .katex-display { overflow-y: hidden }, so reserve 3px inside
   the bottom of annotated display math and draw ::after at bottom: 0; negative
   bottom offsets would be clipped by the host container. */
.dshAnnoMark.dshAnnoAtomic.katex-display { border-bottom: 0; text-decoration: none;
  background: transparent; box-shadow: none; padding-bottom: 3px; }
/* Without a native \tag the inner .katex is tightened to the formula's own
   width so its ::after line hugs the lowest edge; .katex-display itself stays
   the centered block, so the formula is still centered on the page. */
.dshAnnoMark.dshAnnoAtomic.katex-display:not(:has(.tag)) > .katex {
  display: inline-block; position: relative; max-width: 100%; }
.dshAnnoMark.dshAnnoAtomic.katex-display:not(:has(.tag)) > .katex::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: 0;
  border-bottom: 1.5px dashed var(--dshAnnoAccent); pointer-events: none; }
/* With a native \tag the inner .katex must stay block so the tag keeps its
   right-edge alignment; the line is drawn on the outer .katex-display. */
.dshAnnoMark.dshAnnoAtomic.katex-display:has(.tag)::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: 0;
  border-bottom: 1.5px dashed var(--dshAnnoAccent); pointer-events: none; }
/* KaTeX 0.18 labels the equation number .katex-tag (older releases use .tag).
   Handle both: a tagged formula keeps a block inner .katex so the number stays
   right-aligned, and the one underline hangs off the outer .katex-display. */
.dshAnnoMark.dshAnnoAtomic.katex-display:has(.katex-tag) > .katex { display: block; }
.dshAnnoMark.dshAnnoAtomic.katex-display:has(.katex-tag) > .katex::after { content: none; }
.dshAnnoMark.dshAnnoAtomic.katex-display:has(.katex-tag)::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: 0;
  border-bottom: 1.5px dashed var(--dshAnnoAccent); pointer-events: none; }
.dshAnnoMark.dshAnnoAtomic.katex-display:hover {
  background: color-mix(in srgb, var(--dshAnnoAccent) 8%, transparent); border-radius: 4px; }
/* Unified overlay underlines for annotations spanning math or code blocks:
   hide fragmented per-span/per-token borders and draw one continuous dashed
   segment at the lowest edge of each visual line or code block. */
.dshAnnoHasUnifiedLayer { position: relative; }
.dshAnnoMark.dshAnnoMarkUnified { border-bottom-color: transparent; border-bottom-width: 0; }
.dshAnnoMark.dshAnnoMarkUnified.dshAnnoAtomic.katex::after,
.dshAnnoMark.dshAnnoMarkUnified.dshAnnoAtomic.katex-display::after,
.dshAnnoMark.dshAnnoMarkUnified.dshAnnoAtomic.katex-display > .katex::after { content: none; }
.dshAnnoUnderlineLayer { position: absolute; inset: 0; pointer-events: none; z-index: 1; }
.dshAnnoUnderlineSeg { position: absolute; height: 0;
  border-bottom: 1.5px dashed var(--dshAnnoAccent); pointer-events: none; }
/* A jump flash on a display formula keeps the same soft corner, never a hard
   rectangle around a tall fraction. */
.katex-display.dshAnnoFlash { border-radius: 6px; }
.dshAnnoFlash { background: color-mix(in srgb, var(--dshAnnoAccent) 28%, transparent) !important; }
sup.dshAnnoTag { color: var(--dshAnnoAccent); font: 600 10px/1 var(--dsw-font-family, system-ui);
  margin-left: 3px; vertical-align: super; white-space: nowrap; user-select: none; cursor: pointer; }
sup.dshAnnoTag[data-dsh-anno-type="note"] { color: var(--dsw-alias-label-secondary, #aaa); }
sup.dshAnnoTag.dshAnnoMulti { text-decoration: underline dotted; }
.dshAnnoAtomic.katex-display { position: relative; }
/* Pure CSS Grid left-gutter layout (leqno style, separated solely by column-gap
   with no divider border): column 1 pins formula/annotation badges while column 2
   scrolls wide formulas independently without moving or overlapping the badges. */
.katex-display.dshAnnoFormulaHost,
.dshAnnoAtomic.katex-display:has(> .dshAnnoDisplayTags) {
  display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center;
  column-gap: 8px; overflow-x: visible; overflow-y: visible;
}
.katex-display.dshAnnoFormulaHost > .katex,
.dshAnnoAtomic.katex-display:has(> .dshAnnoDisplayTags) > .katex {
  grid-column: 2; grid-row: 1; min-width: 0; max-width: 100%;
  overflow-x: auto; overflow-y: hidden; text-align: center;
}
.dshAnnoMark.dshAnnoAtomic.katex-display.dshAnnoFormulaHost:not(:has(.tag)):not(:has(.katex-tag)) > .katex,
.dshAnnoMark.dshAnnoAtomic.katex-display:has(> .dshAnnoDisplayTags):not(:has(.tag)):not(:has(.katex-tag)) > .katex {
  justify-self: center;
}
.dshAnnoMark.dshAnnoAtomic.katex-display.dshAnnoFormulaHost:has(.tag, .katex-tag)::after,
.dshAnnoMark.dshAnnoAtomic.katex-display:has(> .dshAnnoDisplayTags):has(.tag, .katex-tag)::after {
  grid-column: 2 / 3;
}
.dshAnnoDisplayTags { grid-column: 1; grid-row: 1; position: static;
  display: inline-flex; flex-direction: column; align-items: flex-start; gap: 3px;
  font-family: var(--dsw-font-family, system-ui); }
.dshAnnoDisplayTags > sup.dshAnnoTag { position: static; margin-left: 0; }
/* Display-formula clips: the gutter label and the prose reference share one
   plain cyan inline treatment — coloured text only, no border, no fill — so a
   reference never reads as a button and both stay legible over any host
   surface. Hover raises opacity and adds an underline instead of a box. */
.katex-display.dshAnnoFormulaHost { position: relative; }
sup.dshAnnoTag.dshAnnoFormulaTag { color: var(--dshAnnoFormula); opacity: .92;
  font-size: 10.5px; line-height: 1.2; padding: 0;
  background: none; border: 0; text-decoration: none;
  transition: opacity 120ms ease; }
.katex-display.dshAnnoFormulaHost:hover sup.dshAnnoTag.dshAnnoFormulaTag,
sup.dshAnnoTag.dshAnnoFormulaTag:hover { opacity: 1; text-decoration: underline;
  text-decoration-thickness: 1px; text-underline-offset: 2px; }
/* A formula reference in reply prose or in a sent user message is plain cyan
   text with the sentence's own spacing; the doubled class outranks the later
   .dshAnnoUserTag/.dshAnnoReplyTag colour rules. */
.dshAnnoFormulaRef, .dshAnnoUserTag.dshAnnoFormulaRef, .dshAnnoReplyTag.dshAnnoFormulaRef {
  display: inline-block; padding: 0; margin: 0;
  font-size: .9em; font-weight: 500; color: var(--dshAnnoFormula);
  background: none; border: 0; text-decoration: none; }
.dshAnnoFormulaRef:hover, .dshAnnoUserTag.dshAnnoFormulaRef:hover,
.dshAnnoReplyTag.dshAnnoFormulaRef:hover {
  text-decoration: underline; text-decoration-thickness: 1px;
  text-underline-offset: 2px; }
.dshAnnoUserTag, .dshAnnoReplyTag { color: var(--dshAnnoAccent); cursor: pointer; user-select: none; }
.dshAnnoUserTag:hover, .dshAnnoReplyTag:hover { text-decoration: underline; }
.dshAnnoBar, .dshAnnoEditor, .dshAnnoTip, .dshAnnoChooser, .dshAnnoToast {
  color: var(--dsw-alias-label-primary, #e6e6e6); background: var(--dsw-alias-bg-layer-2, #26262a);
  border: 1px solid var(--dsw-alias-border-l2, #555); border-radius: 6px;
  font: 13px/1.5 var(--dsw-font-family, system-ui); box-shadow: 0 5px 20px #0003; }
.dshAnnoBar { position: fixed; z-index: 1330; display: flex; gap: 2px; padding: 3px; }
.dshAnnoBar.is-native { position: static; }
.dshAnnoBar button, .dshAnnoBtn, .dshAnnoSbBtn { border: 0; border-radius: 4px; color: inherit;
  background: transparent; font: inherit; cursor: pointer; padding: 3px 9px; }
.dshAnnoBar button:hover, .dshAnnoBtn:hover, .dshAnnoSbBtn:hover {
  background: var(--dsw-alias-interactive-bg-hover, #ffffff12); }
.dshAnnoEditor { position: fixed; z-index: 1340; padding: 10px; width: 392px; max-width: calc(100vw - 16px); }
.dshAnnoEditorTitle { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 5px;
  margin-bottom: 8px; color: var(--dshAnnoAccent); font-size: 12px; cursor: move; user-select: none; }
.dshAnnoEditorQuote { border-left: 2px solid var(--dshAnnoAccent); padding-left: 8px;
  max-height: 80px; overflow: auto; white-space: pre-wrap; margin-bottom: 8px;
  color: var(--dsw-alias-label-secondary, #aaa); font-size: 12px; }
.dshAnnoEditor textarea, .dshAnnoSbEdit { width: 100%; min-height: 76px; max-height: 220px; resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2, #555); border-radius: 4px; padding: 7px;
  color: inherit; background: var(--dsw-alias-bg-layer-1, #1e1e21); font: inherit; }
.dshAnnoEditorFoot { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; }
.dshAnnoEditorHint { font-size: 11px; color: var(--dsw-alias-label-tertiary, #888); }
.dshAnnoTip { position: fixed; z-index: 1350; padding: 8px 10px; width: max-content;
  max-width: min(460px, calc(100vw - 16px)); max-height: 300px; overflow: auto; overscroll-behavior: contain; }
.dshAnnoTipNote, .dshAnnoTipContext, .dshAnnoTipQuote { white-space: pre-wrap; overflow-wrap: anywhere; }
.dshAnnoTipContext { margin-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1, #444);
  padding-top: 6px; font-size: 12px; }
.dshAnnoTip.is-formula { width: max-content; max-width: min(460px, calc(100vw - 16px)); }
.dshAnnoTip.is-outline-preview { width: max-content; max-width: min(460px, calc(100vw - 16px)); }
.dshAnnoTipLead { min-width: 0; font-size: 12px;
  margin-bottom: 6px; line-height: 1.5; font-weight: 400; overflow-wrap: anywhere; }
.dshAnnoTipLead p { margin: 0; }
.dshAnnoTipFormula { overflow-x: auto; overflow-y: hidden; padding: 4px 0;
  max-width: min(420px, calc(100vw - 48px)); }
/* Hover previews are reading surfaces, not dimmed tooltips: every prose block
   and the KaTeX formula use the host's primary label colour with no reduced
   opacity, so a preview matches the reply text it was taken from. Hierarchy
   inside a preview comes from font size and layout, never from a weaker ink. */
.dshAnnoTip, .dshAnnoTipLead, .dshAnnoTipQuote, .dshAnnoTipNote, .dshAnnoTipContext,
.dshAnnoTipFormula, .dshAnnoTip .dshAnnoTipFormula .katex,
.dshAnnoTip .dshAnnoTipFormula .katex-display {
  color: var(--dsw-alias-label-primary, inherit); }
/* The official MarkdownText "compact" root declares its own tertiary label ink.
   A declaration on that mounted child always outranks the colour a preview card
   passes down by inheritance, so a Markdown lead, quote or note reads grey while
   the KaTeX formula beside it stays bright. Every official root mounted in a
   preview inherits the card ink instead: the doubled attribute keeps this rule
   (0,3,0) ahead of the host's .markdown.compact pair (0,2,0) whatever the
   <style> injection order, and inherit keeps the formula rule above in charge. */
.dshAnnoTip [data-markdown-variant="compact"][data-markdown-variant="compact"] {
  color: inherit; }
.dshAnnoChooser { position: fixed; z-index: 1378; width: 300px; max-width: calc(100vw - 16px);
  max-height: 300px; overflow: auto; padding: 6px; }
.dshAnnoChooserHead { padding: 4px 6px; color: var(--dsw-alias-label-secondary, #aaa); font-size: 11px; }
.dshAnnoChooserRow { display: flex; gap: 6px; align-items: center; padding: 6px; cursor: pointer; }
.dshAnnoChooserRow:hover, .dshAnnoChooserRow.is-visible { background: var(--dsw-alias-interactive-bg-hover, #ffffff12); }
.dshAnnoChooserTag { color: var(--dshAnnoAccent); white-space: nowrap; }
.dshAnnoChooserNote { flex: 1; overflow-wrap: anywhere; }
.dshAnnoChooserBadge { color: var(--dsw-alias-label-tertiary, #888); font-size: 10px; white-space: nowrap; }
.dshAnnoChooserDel { border: 0; background: none; color: inherit; cursor: pointer; }
.dshAnnoSb { height: 100%; display: flex; flex-direction: column; min-height: 0;
  font: 13px/1.55 var(--dsw-font-family, system-ui); color: var(--dsw-alias-label-primary, #ddd); }
.dshAnnoSbList { overflow: auto; padding: 8px 12px 20px; }
.dshAnnoSbHead { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; padding: 4px 0 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, #444); }
.dshAnnoSbPref { display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 0; border-bottom: 1px solid var(--dsw-alias-border-l1, #444); }
.dshAnnoSbPrefLabel { color: var(--dsw-alias-label-tertiary, #888); font-size: 11px; white-space: nowrap; }
.dshAnnoSbPrefGroup { display: inline-flex; align-items: center; gap: 3px; }
.dshAnnoSbPrefBtn { border: 1px solid var(--dsw-alias-border-l2, #555); border-radius: 4px;
  background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
  font: inherit; font-size: 11px; line-height: 1.3; padding: 1px 6px; cursor: pointer;
  font-variant-numeric: tabular-nums; }
.dshAnnoSbPrefBtn:hover { background: var(--dsw-alias-interactive-bg-hover, #ffffff12); color: inherit; }
.dshAnnoSbPrefBtn.is-active { border-color: var(--dshAnnoAccent); color: var(--dshAnnoAccent);
  background: color-mix(in srgb, var(--dshAnnoAccent) 12%, transparent); }
.dshAnnoSbTitle { font-size: 13px; }
.dshAnnoSbVersion, .dshAnnoSbSub, .dshAnnoSbItemMeta { color: var(--dsw-alias-label-tertiary, #888); font-size: 11px; }
.dshAnnoSbTabs { display: flex; gap: 2px; padding: 8px 0 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, #444); }
.dshAnnoSbTab { flex: 1 1 auto; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  border: 0; border-radius: 4px; background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
  font: inherit; font-size: 12px; padding: 5px 6px; cursor: pointer; white-space: nowrap; }
.dshAnnoSbTab:hover { background: var(--dsw-alias-interactive-bg-hover, #ffffff12); color: inherit; }
.dshAnnoSbTab.is-active { color: var(--dshAnnoAccent);
  background: color-mix(in srgb, var(--dshAnnoAccent) 12%, transparent); }
.dshAnnoSbTabCount { font-size: 10px; opacity: .75; }
.dshAnnoSbItemKind, .dshAnnoSbTime { color: var(--dsw-alias-label-tertiary, #888); font-size: 11px; }
.dshAnnoSbTime { margin-left: 6px; }
.dshAnnoSbPending { color: var(--dshAnnoAccent); border: 1px solid currentColor; border-radius: 3px;
  font-size: 10px; padding: 0 4px; margin-left: 6px; }
.dshAnnoSbItem[data-dsh-anno-state="pending"] { border-left: 2px solid var(--dshAnnoAccent); padding-left: 8px; }
.dshAnnoSbGroupHead { width: 100%; display: flex; gap: 7px; border: 0; background: none; color: inherit;
  font: inherit; font-size: 12px; padding: 12px 2px 5px; cursor: pointer; text-align: left; }
.dshAnnoSbGroupHead.is-collapsed { opacity: .85; }
.dshAnnoSbGroupHead.is-current { color: var(--dshAnnoAccent); }
.dshAnnoSbGroupCount { margin-left: auto; font-size: 11px; opacity: .7; }
.dshAnnoSbItem { position: relative; padding: 9px 4px; border-bottom: 1px solid var(--dsw-alias-border-l1, #444); }
.dshAnnoSbTopActions { position: absolute; right: 0; top: 7px; display: flex; gap: 4px; }
.dshAnnoSbIcon, .dshAnnoSbItemTag, .dshAnnoSbOverlapTag { border: 0; background: none; color: var(--dshAnnoAccent);
  font: inherit; cursor: pointer; padding: 0 3px; }
.dshAnnoSbIcon { color: var(--dsw-alias-label-secondary, #aaa); }
.dshAnnoSbItemMeta { padding-right: 45px; margin-bottom: 5px; }
.dshAnnoSbItemQuote { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary, #aaa); font-size: 12px; }
.dshAnnoSbItemNote { margin-top: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.dshAnnoSbEditActions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.dshAnnoSbOverlap { margin-top: 6px; color: var(--dsw-alias-label-tertiary, #888); font-size: 11px; }
.dshAnnoSbEmpty { padding: 24px 4px; color: var(--dsw-alias-label-tertiary, #888); }
/* Local sidebar search: one quiet line under the tabs, no host chrome. */
.dshAnnoSbSearch { display: flex; align-items: center; gap: 4px; padding: 6px 0 2px; }
.dshAnnoSbSearchInput { flex: 1 1 auto; min-width: 0; border: 1px solid var(--dsw-alias-border-l2, #555);
  border-radius: 4px; background: var(--dsw-alias-bg-layer-1, #1e1e21); color: inherit;
  font: inherit; font-size: 12px; padding: 4px 7px; }
.dshAnnoSbSearchInput::placeholder { color: var(--dsw-alias-label-tertiary, #888); }
.dshAnnoSbSearchInput:focus-visible { outline: 1px solid var(--dshAnnoAccent); outline-offset: 0; }
.dshAnnoSbSearchClear { border: 0; border-radius: 4px; background: transparent;
  color: var(--dsw-alias-label-secondary, #aaa); font: inherit; font-size: 13px; line-height: 1;
  padding: 2px 6px; cursor: pointer; }
.dshAnnoSbSearchClear:hover { background: var(--dsw-alias-interactive-bg-hover, #ffffff12); color: inherit; }
.dshAnnoSbSearchMeta { padding: 4px 1px 0; color: var(--dsw-alias-label-tertiary, #888); font-size: 11px; }
/* Batch-syntax micro hint at the bottom of the current-turn tab. */
.dshAnnoSbHint { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 6px; margin-top: 14px; padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1, #444);
  color: var(--dsw-alias-label-tertiary, #888); font-size: 11px; line-height: 1.5; }
.dshAnnoSbHintText { min-width: 0; overflow-wrap: anywhere; }
.dshAnnoSbHintCopy { flex: none; border: 1px solid var(--dsw-alias-border-l2, #555);
  border-radius: 4px; background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
  font: inherit; font-size: 11px; padding: 2px 7px; cursor: pointer; }
.dshAnnoSbHintCopy:hover, .dshAnnoSbHintCopy:focus-visible {
  border-color: var(--dshAnnoAccent); color: var(--dshAnnoAccent); }
/* Card affordances: copy the reference token / open the source reader. */
.dshAnnoSbCopy, .dshAnnoSbRead { font-size: 12px; line-height: 1; }
.dshAnnoSbCopy:hover, .dshAnnoSbRead:hover { color: var(--dshAnnoAccent); }
/* Reader title bar close button (Esc and right click stay available too). */
.dshAnnoReaderClose { flex: none; width: 16px; height: 14px; padding: 0; border: 0;
  border-radius: 3px; background: transparent; color: inherit;
  font: 600 11px/1 var(--dsw-font-family, system-ui); cursor: pointer; opacity: .55; }
.dshAnnoReaderClose:hover, .dshAnnoReaderClose:focus-visible { opacity: 1;
  background: var(--dsw-alias-interactive-bg-hover, #ffffff12); }
.dshAnnoChipFlash { background: color-mix(in srgb, var(--dshAnnoAccent) 30%, transparent) !important;
  border-radius: 4px; }
/* Chip close buttons: a fixed layer above the Lexical contenteditable; only the
   buttons take pointer events, so the composer keeps its caret and undo. */
.dshAnnoChipDock { position: fixed; inset: 0; z-index: 1336; pointer-events: none; }
.dshAnnoChipDel { position: fixed; width: 14px; height: 14px; padding: 0; margin: 0;
  border: 1px solid var(--dsw-alias-border-l2, #555); border-radius: 50%;
  background: var(--dsw-alias-bg-layer-2, #26262a); color: var(--dsw-alias-label-secondary, #aaa);
  font: 600 10px/1 var(--dsw-font-family, system-ui); display: grid; place-items: center;
  pointer-events: auto; cursor: pointer; opacity: .8; }
.dshAnnoChipDel:hover, .dshAnnoChipDel:focus-visible { opacity: 1; border-color: currentColor;
  color: var(--dsw-alias-label-primary, #e6e6e6); }
/* ---------- composer formula chips: native text + math icon ----------
   The input keeps the host's untouched Lexical subtree; an attribute on the
   outer chip swaps the default session SVG icon for a cyan ∑ via CSS. */
[data-composer-chip="annotate"][data-dsh-anno-chip-kind="formula"] > span {
  color: var(--dshAnnoFormula) !important;
}
[data-composer-chip="annotate"][data-dsh-anno-chip-kind="formula"] svg {
  display: none !important;
}
[data-composer-chip="annotate"][data-dsh-anno-chip-kind="formula"] > span::before {
  content: '∑'; flex: none; display: inline-flex; align-items: center; justify-content: center;
  font: 600 13px/1 KaTeX_Main, 'Times New Roman', serif; color: var(--dshAnnoFormula);
}
/* The bubble is positioned by JS (left/top) next to its trigger element, or
   bottom-centered when it has none; it never covers the composer. */
.dshAnnoToast { position: fixed; z-index: 1390; padding: 7px 12px; pointer-events: none;
  max-width: min(360px, calc(100vw - 16px)); white-space: normal; overflow-wrap: anywhere; }
/* ---------- official Markdown inside plugin-owned containers ----------
   The sent user bubble's container copies the host bubble class, and that class
   sets \`white-space:pre-wrap\`. The doubled class beats it regardless of the
   <style> injection order. A blanket \`.dshAnnoRich *\` rule is avoided on
   purpose: it would outrank the official code-block line rule
   (white-space:pre) and collapse code indentation. */
.dshAnnoRich.dshAnnoRich { white-space: normal; text-align: start; min-width: 0;
  overflow-wrap: anywhere; }
.dshAnnoRich.dshAnnoRich p { margin: .35em 0; }
.dshAnnoRich.dshAnnoRich :is(h1, h2, h3, h4) { margin: .5em 0 .3em; }
.dshAnnoRich.dshAnnoRich ul, .dshAnnoRich.dshAnnoRich ol { margin: .35em 0; padding-left: 1.4em; }
.dshAnnoRich.dshAnnoRich blockquote { margin: .35em 0; }
.dshAnnoRich.dshAnnoRich pre { margin: .45em 0; white-space: pre; word-break: normal;
  overflow-wrap: normal; }
.dshAnnoRich.dshAnnoRich > div > :first-child, .dshAnnoRich.dshAnnoRich > :first-child {
  margin-top: 0; }
.dshAnnoRich.dshAnnoRich > div > :last-child, .dshAnnoRich.dshAnnoRich > :last-child {
  margin-bottom: 0; }
.dshAnnoRich [data-code-block-banner] { display: none; }
.dshAnnoRich .md-code-block {
  --dsl-code-block-background: var(--dsw-alias-markdown-code-block, color-mix(in srgb, currentColor 6%, transparent));
  --dsl-code-block-content-font: var(--dsw-font-markdown-code-block, 12px/1.55 ui-monospace, SFMono-Regular, Consolas, monospace);
  background: var(--dsl-code-block-background);
  border: 1px solid var(--dsw-alias-border-l2, #8884); border-radius: 6px; }
.dshAnnoRich .katex-display { overflow-x: auto; overflow-y: hidden; }
/* A missing/broken official renderer still shows the original text. */
.dshAnnoRichFallback.dshAnnoRichFallback { white-space: pre-wrap; overflow-wrap: anywhere; }
/* Hover note: the header stays a plain text prefix, the note body is Markdown. */
.dshAnnoTipRich.dshAnnoTipRich p { margin: .3em 0; }
.dshAnnoTipRich.dshAnnoTipRich :first-child { margin-top: 0; }
.dshAnnoTipRich.dshAnnoTipRich :last-child { margin-bottom: 0; }
.dshAnnoTipRich.dshAnnoTipRich { max-height: 240px; overflow: auto; }
/* Sidebar history entries: a rendered quote/comment scrolls inside its card. */
.dshAnnoSbItemQuote.dshAnnoSbRich, .dshAnnoSbItemNote.dshAnnoSbRich {
  max-height: 140px; overflow: auto; white-space: normal; }
.dshAnnoSbRich p { margin: .3em 0; }
.dshAnnoSbRich :first-child { margin-top: 0; }
.dshAnnoSbRich :last-child { margin-bottom: 0; }
/* ---------- sent-message question quote blocks ----------
   A located !id! “quote” row (plus the user's comment after it) renders as a
   blockquote-like card without any blockquote marker characters: the left
   border wraps both the weak-coloured origin and the normal-coloured comment,
   and both share one left edge (the border + padding live on the block only). */
/* Match the host's own Markdown blockquote chrome: --dsw-alias-border-l2 is
   only 10% black in the light theme, while blockquote uses the caption label
   colour. Same width (2px) and the same 14px content inset, so the origin and
   the comment keep one shared left edge. */
.dshAnnoQuoteBlock { border-left: 2px solid var(--dsw-alias-label-caption, #999);
  padding-left: 14px; margin: .45em 0; }
.dshAnnoQuoteOrigin { color: var(--dsw-alias-label-secondary, #aaa); }
/* The official MarkdownText root sets the primary label colour; inherit the
   weak colour here instead (links/code inside keep their own colours). */
.dshAnnoQuoteOrigin > div { color: inherit; }
/* The row tag chip stays the accent colour even inside the weakened origin. */
.dshAnnoQuoteOrigin .dshAnnoUserTag { color: var(--dshAnnoAccent); }
.dshAnnoQuoteOrigin .dshAnnoFormulaRef { color: var(--dshAnnoFormula); }
.dshAnnoQuoteNote { color: inherit; }
.dshAnnoQuoteNote > div { color: inherit; }
.dshAnnoRich .dshAnnoQuoteBlock p:first-child { margin-top: 0; }
.dshAnnoRich .dshAnnoQuoteBlock p:last-child { margin-bottom: 0; }
.dshAnnoRich .dshAnnoQuoteOrigin > div > :last-child { margin-bottom: .2em; }
.dshAnnoRichPart { margin: .45em 0; }

/* Use the host's menu material and rail colours, including in body portals.
   Keep legible fallbacks for hosts that have not published a theme token. */
.dshAnnoStaging, .dshAnnoBangPicker, .dshAnnoOutline {
  color-scheme: light;
  --dshAnnoUiInk: var(--dsw-alias-label-primary, light-dark(#242938, #eceef4));
  --dshAnnoUiMuted: var(--dsw-alias-label-secondary, light-dark(#4b5568, #b7bfce));
  --dshAnnoUiTertiary: var(--dsw-alias-label-tertiary, light-dark(#626e81, #a5adbd));
  --dshAnnoUiPanelTint: var(--dsw-specific-menu, transparent);
  --dshAnnoUiPanelBase: var(--dsw-alias-bg-base, light-dark(#fff, #1e222b));
  --dshAnnoUiLine: var(--dsw-alias-border-l1, light-dark(#e4e8ef, #3c424e));
  --dshAnnoUiTick: var(--dsw-alias-border-l4, light-dark(#8994a5, #788295));
  /* The one variable a user changes to re-colour turn stars. Brand business
     blue by default, with the host link colour and a light/dark pair behind it. */
  --dshAnnoStarBar: var(--dsw-alias-state-business-primary, var(--dsw-alias-link, light-dark(#2563eb, #6ea8fe)));
  --dshAnnoUiHover: var(--dsw-alias-interactive-bg-hover, light-dark(#2631480f, #ffffff14));
  --dshAnnoUiSelected: var(--dsw-alias-interactive-bg-hover-accent, var(--dshAnnoUiHover));
  --dshAnnoUiBlue: var(--dsw-alias-link, light-dark(#2458ad, #9bc2ff));
  --dshAnnoUiGreen: var(--dsw-alias-state-success-primary, light-dark(#167244, #75df9c));
  --dshAnnoUiAmber: var(--dsw-alias-state-warn-label, light-dark(#916219, #edbc68));
  --dshAnnoUiFocus: var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dshAnnoUiBlue)));
  color: var(--dshAnnoUiInk); font: 12px/1.45 var(--dsw-font-family, system-ui);
}
[data-ds-dark-theme] :is(.dshAnnoStaging, .dshAnnoBangPicker, .dshAnnoOutline) { color-scheme: dark; }
.dshAnnoBangPicker {
  --dsw-elevation-stroke-color: var(--dshAnnoUiLine);
  border: 0; border-radius: var(--dsw-radius-lg, 10px);
  /* Composite the host's translucent menu tint over an opaque theme surface. */
  background: linear-gradient(var(--dshAnnoUiPanelTint), var(--dshAnnoUiPanelTint)), var(--dshAnnoUiPanelBase);
  box-shadow: var(--dsw-elevation-panel,
      0 0 0 1px var(--dshAnnoUiLine), 0 3px 12px light-dark(#26314816, #0005));
}
.dshAnnoStaging button, .dshAnnoOutline button {
  border: 0; border-radius: 4px; background: transparent; color: inherit;
  padding: 2px 5px; font: inherit; cursor: pointer;
}
.dshAnnoStaging button:enabled:hover, .dshAnnoOutline button:hover { background: var(--dshAnnoUiHover); }
.dshAnnoStaging button:focus-visible, .dshAnnoOutline button:focus-visible {
  outline: 1px solid var(--dshAnnoUiFocus); outline-offset: -1px;
}
.dshAnnoStaging button:disabled { opacity: .55; cursor: default; }

/* Bare chip strip aligned with the composer card: zero shell, no card chrome. */
.dshAnnoStaging {
  box-sizing: border-box; flex: none;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) * 2);
  max-width: var(--dsh-composer-card-max-width, 760px);
  margin: 0 auto -2px;
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 var(--dsw-radius-xl, 14px) 0;
  background: transparent; border: 0; box-shadow: none;
}
.dshAnnoStagingCapsule {
  display: inline-flex; align-items: center; flex: none;
  border: 1px solid color-mix(in srgb, var(--dshAnnoCapsuleTone) 36%, transparent);
  border-radius: 999px; white-space: nowrap;
  color: color-mix(in srgb, var(--dshAnnoCapsuleTone) 75%, var(--dshAnnoUiInk));
  background: var(--dshAnnoCapsuleFill);
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.dshAnnoStagingCapsule.is-pending {
  --dshAnnoCapsuleTone: var(--dshAnnoUiBlue);
  --dshAnnoCapsuleFill: var(--dsw-alias-state-business-tertiary, light-dark(#e6efff, #34435e));
}
.dshAnnoStagingCapsule.is-used {
  --dshAnnoCapsuleTone: var(--dshAnnoUiGreen);
  --dshAnnoCapsuleFill: var(--dsw-alias-state-success-tertiary, light-dark(#e6faed, #253e2f));
}
.dshAnnoStaging button.dshAnnoStagingInsert {
  border-radius: 999px 0 0 999px; padding: 1px 4px 1px 7px;
  font-size: 11px; line-height: 1.45; font-variant-numeric: tabular-nums;
}
.dshAnnoStaging button.dshAnnoStagingDelete {
  flex: none; color: color-mix(in srgb, currentColor 55%, transparent);
  border-radius: 0 999px 999px 0; padding: 1px 6px 1px 2px; font-size: 11px; line-height: 1.45;
}
.dshAnnoStaging button.dshAnnoStagingInsert:enabled:hover,
.dshAnnoStaging button.dshAnnoStagingDelete:enabled:hover {
  background: color-mix(in srgb, var(--dshAnnoCapsuleTone) 12%, transparent);
}
.dshAnnoStaging button.dshAnnoStagingDelete:enabled:hover {
  color: var(--dsw-alias-state-error-primary, light-dark(#a82b3a, #ff9296));
}

/* Inline ! completion; available height is measured at the caret. */
.dshAnnoBangPicker {
  position: fixed; z-index: 1450; width: 300px; max-width: calc(100vw - 16px);
  max-height: min(260px, var(--dshAnnoPickerAvailableHeight, 260px)); overflow-y: auto;
  overscroll-behavior: contain; scrollbar-width: thin; padding: 4px;
}
.dshAnnoBangPickerOption {
  display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: baseline;
  gap: 1px 8px; padding: 5px 7px; border-radius: var(--dsw-radius-sm, 4px); cursor: pointer;
}
.dshAnnoBangPickerOption:hover, .dshAnnoBangPickerOption.is-active { background: var(--dshAnnoUiHover); }
.dshAnnoBangPickerToken { color: var(--dshAnnoUiBlue); font-family: ui-monospace, monospace; }
.dshAnnoBangPickerOption.is-batch .dshAnnoBangPickerToken { font-weight: 700; }
.dshAnnoBangPickerOption.is-note .dshAnnoBangPickerToken { color: var(--dshAnnoUiAmber); }
.dshAnnoBangPickerOption.is-used .dshAnnoBangPickerToken { color: var(--dshAnnoUiMuted); }
.dshAnnoBangPickerOption.is-formula .dshAnnoBangPickerToken { color: var(--dshAnnoFormula); }
.dshAnnoBangPickerLabel, .dshAnnoBangPickerHint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshAnnoBangPickerHint { grid-column: 2; font-size: 11px; color: var(--dshAnnoUiInk); }
.dshAnnoBangPickerHint p, .dshAnnoBangPickerLabel p { display: inline; margin: 0; }
.dshAnnoBangPickerHint .katex, .dshAnnoBangPickerLabel .katex { font-size: 1em; }
/* A candidate row is a reading surface, not dimmed chrome: the excerpt under a
   token and the KaTeX preview are body text and take the popup's primary ink
   (hierarchy stays with font size). The host's official compact Markdown root
   declares its own tertiary ink on the mounted child, which outranks the colour
   inherited from the row; the doubled attribute keeps this rule (0,3,0) ahead of
   the host's .markdown.compact pair (0,2,0) whatever the <style> injection
   order. Formula tokens keep their own semantic colour. */
.dshAnnoBangPicker [data-markdown-variant="compact"][data-markdown-variant="compact"] {
  color: inherit; }
.dshAnnoBangPickerFormula .katex, .dshAnnoBangPickerFormula .katex-display,
.dshAnnoBangPickerLabel .katex, .dshAnnoBangPickerHint .katex {
  color: var(--dshAnnoUiInk); }
/* Formula candidates render as left-aligned display math in the second column;
   the popup widens for them and a long formula scrolls horizontally. */
.dshAnnoBangPicker.has-formula { width: 420px; max-width: calc(100vw - 16px); }
.dshAnnoBangPickerOption.is-formula { align-items: center; }
.dshAnnoBangPickerFormula { min-width: 0; overflow-x: auto; overflow-y: hidden;
  scrollbar-width: thin; text-align: left; padding: 2px 0; }
.dshAnnoBangPickerFormula::-webkit-scrollbar { height: 4px; }
.dshAnnoBangPickerFormula::-webkit-scrollbar-thumb { border-radius: 2px;
  background: color-mix(in srgb, var(--dshAnnoFormula) 35%, transparent); }
/* KaTeX display math is centered and carries block margins by default; inside
   a picker row it must hug the left edge and let the container scroll instead. */
.dshAnnoBangPickerFormula p { margin: 0 !important; }
.dshAnnoBangPickerFormula .katex-display { margin: 0 !important; padding: 0 !important;
  text-align: left !important; overflow: visible !important; }
.dshAnnoBangPickerFormula .katex-display > .katex { display: inline-block !important;
  text-align: left !important; white-space: nowrap; }
.dshAnnoBangPickerFormula .katex-display > .katex > .katex-html {
  display: inline-block !important; text-align: left !important; }
/* KaTeX places a display tag in an absolutely/flex positioned right-hand box;
   under the
   left-aligned inline-block row it would overlap the formula's right edge, so
   the tag flows inline after the formula instead. */
.dshAnnoBangPickerFormula .katex-display > .katex > .katex-html > .tag,
.dshAnnoBangPickerFormula .katex-tag {
  position: static !important; float: none !important; display: inline-block;
  margin-left: 1.2em; }

/* Fixed-pitch navigation aligned with TurnNavigator.module.css.
   Keep the official rail mounted and measurable for @tanstack/react-virtual
   so its live <button data-index> marks stay clickable via delegation. */
[data-dsh-anno-hidden-rail="1"] {
  visibility: hidden !important;
  pointer-events: none !important;
}
/* The unanchored body-portal fallback must stay under host overlays (Settings
   panel z-index 1000, Onboarding 900) and under our own popovers. */
.dshAnnoOutline { position: fixed; z-index: 20; width: 40px; pointer-events: none; }
/* Anchored inside [data-conversation-content], same layer as the official rail
   \`.slot\` (z-index 7): above code-block banners (6), below the composer (9). */
.dshAnnoOutline.is-anchored { position: absolute; left: 12px; z-index: 7; }
.dshAnnoOutlineTicks {
  position: absolute; top: 50%; left: 0; width: 100%; padding: 1px 0; transform: translateY(-50%);
  max-height: min(max(0px, calc(var(--dsh-conversation-viewport-height, 100dvh) - var(--dsh-composer-height, 152px) - 64px)), 420px, 100%);
  overflow: hidden auto; overscroll-behavior: contain; scrollbar-width: none; pointer-events: auto;
}
.dshAnnoOutlineTicks::-webkit-scrollbar { display: none; }
.dshAnnoOutlineTicks.is-fade-top {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 24px, #000 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 24px, #000 100%);
}
.dshAnnoOutlineTicks.is-fade-bottom {
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 24px), transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 24px), transparent 100%);
}
.dshAnnoOutlineTicks.is-fade-top.is-fade-bottom {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%);
}
.dshAnnoOutline button.dshAnnoOutlineTick {
  display: flex; align-items: center; gap: 2px; width: 100%; height: 10px;
  padding: 0; border-radius: var(--dsw-radius-sm, 4px);
}
.dshAnnoOutline button.dshAnnoOutlineTick:hover { background: transparent; }
.dshAnnoOutlineTick::before {
  content: ''; flex: none; width: 12px; height: 2px; border-radius: 2px;
  background: var(--dsw-alias-border-l4, var(--dshAnnoUiTick));
  transition: width 140ms ease, background-color 140ms ease;
}
.dshAnnoOutlineTick:hover::before { width: 16px; background: var(--dsw-alias-label-tertiary, var(--dshAnnoUiTertiary)); }
.dshAnnoOutlineTick.is-active::before { width: 20px; background: var(--dsw-alias-label-primary, var(--dshAnnoUiInk)); }
.dshAnnoOutlineTick.is-active:hover::before { width: 20px; background: var(--dsw-alias-label-primary, var(--dshAnnoUiInk)); }
.dshAnnoOutlineTick:focus-visible::before { width: 20px; background: var(--dshAnnoUiFocus); }
/* A turn the client has not paged in yet: the official \`.markUnloaded\` tick is
   thinner and dimmer. Hover/active/focus keep their stronger full tick. */
.dshAnnoOutlineTick.is-unloaded::before { width: 8px; opacity: .6; }
.dshAnnoOutlineTick.is-unloaded:hover::before { width: 16px; opacity: 1; }
.dshAnnoOutlineTick.is-unloaded.is-active::before { width: 20px; opacity: 1; background: var(--dsw-alias-label-primary, var(--dshAnnoUiInk)); }
.dshAnnoOutlineTick.is-unloaded.is-active:hover::before { width: 20px; opacity: 1; background: var(--dsw-alias-label-primary, var(--dshAnnoUiInk)); }
.dshAnnoOutlineTick.is-unloaded:focus-visible::before { width: 20px; opacity: 1; }
/* Paging an unloaded turn in: the official \`.markBusy\` pulse. */
.dshAnnoOutlineTick.is-busy::before { animation: dshAnnoOutlineTickBusy 1s ease-in-out infinite; }
/* A starred turn keeps the official tick geometry and only swaps the colour to
   the single star token, so re-colouring bookmarks later is a one-variable edit.
   The four states stay distinct: default = short tick, active = long ink tick,
   starred = short star tick, active + starred = long star tick. The active rule
   would otherwise win by source order and paint the active star white/ink, so
   the combined rule is declared last and explicitly restates the star colour. */
.dshAnnoOutlineTick.is-starred::before { background: var(--dshAnnoStarBar); opacity: 1; }
.dshAnnoOutlineTick.is-starred:hover::before { width: 16px; background: var(--dshAnnoStarBar); }
.dshAnnoOutlineTick.is-starred:focus-visible::before { background: var(--dshAnnoStarBar); }
.dshAnnoOutlineTick.is-unloaded.is-starred::before { width: 8px; opacity: 1; }
.dshAnnoOutlineTick.is-unloaded.is-starred:hover::before { width: 16px; background: var(--dshAnnoStarBar); opacity: 1; }
.dshAnnoOutlineTick.is-active.is-starred::before { width: 20px; background: var(--dshAnnoStarBar); }
.dshAnnoOutlineTick.is-active.is-starred:hover::before { width: 20px; background: var(--dshAnnoStarBar); }
.dshAnnoOutlineDot { flex: none; width: 4px; height: 4px; border-radius: 100%; background: var(--dshAnnoUiKind); }
.dshAnnoOutline [data-anno-kind="pending"] { --dshAnnoUiKind: var(--dshAnnoUiBlue); }
.dshAnnoOutline [data-anno-kind="sent"] { --dshAnnoUiKind: var(--dshAnnoUiGreen); }
.dshAnnoOutline [data-anno-kind="note"] { --dshAnnoUiKind: var(--dsw-alias-state-warn-primary, var(--dshAnnoUiAmber)); }
.dshAnnoOutlineCard {
  position: absolute; left: 26px; box-sizing: border-box;
  width: 280px; max-width: calc(100vw - 64px);
  padding: 10px 12px; border: 0;
  border-radius: var(--dsw-radius-lg, 12px);
  color: var(--dsw-alias-label-primary, var(--dshAnnoUiInk));
  background: var(--dsw-alias-bg-layer-1, light-dark(#ffffff, #25262b));
  box-shadow: var(--dsw-elevation-panel,
      0 0 0 1px var(--dshAnnoUiLine), 0 4px 16px light-dark(#00000018, #00000055));
  grid-template-rows: auto minmax(0, 1fr); gap: 6px;
  max-height: min(65vh, 460px, 100%); overflow: hidden; pointer-events: auto;
  animation: dshAnnoOutlineEnter 120ms ease-out;
}
.dshAnnoOutlineHead { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dshAnnoOutline button.dshAnnoOutlineTitle {
  display: flex; align-items: baseline; gap: 5px;
  flex: 1 1 auto; min-width: 0; overflow: hidden; padding: 0; text-align: start;
}
.dshAnnoOutline button.dshAnnoOutlineTitle:hover { background: transparent; }
.dshAnnoOutlineTurnNo {
  flex: none; font-size: 11px; line-height: 18px; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, var(--dshAnnoUiTertiary));
}
.dshAnnoOutlinePrompt {
  display: block; flex: 1 1 auto; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font: var(--dsw-font-xs-strong-13, 600 13px/18px var(--dsw-font-family, system-ui));
  color: var(--dsw-alias-label-primary, var(--dshAnnoUiInk));
}
.dshAnnoOutlineControls { flex: none; display: inline-flex; align-items: center; gap: 2px; }
.dshAnnoOutline button.dshAnnoOutlineIconBtn {
  flex: none; inline-size: 20px; block-size: 20px; padding: 0; border-radius: 5px;
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--dsw-alias-label-tertiary, var(--dshAnnoUiTertiary));
  opacity: .65; transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
}
.dshAnnoOutline button.dshAnnoOutlineIconBtn:hover,
.dshAnnoOutline button.dshAnnoOutlineIconBtn:focus-visible {
  opacity: 1; color: var(--dsw-alias-label-primary, var(--dshAnnoUiInk));
  background: var(--dshAnnoUiHover);
}
.dshAnnoOutline button:is(.dshAnnoOutlineFilter.is-active, .dshAnnoOutlinePin.is-pinned) {
  opacity: 1; color: var(--dshAnnoUiBlue);
  background: color-mix(in srgb, var(--dshAnnoUiBlue) 12%, transparent);
}
/* The card's star switch: quiet when off, star-tinted while this turn is kept.
   20x20 matches every other header control. */
.dshAnnoOutline button.dshAnnoOutlineStar.is-starred {
  opacity: 1; color: var(--dshAnnoStarBar);
  background: color-mix(in srgb, var(--dshAnnoStarBar) 12%, transparent);
}
.dshAnnoOutline button.dshAnnoOutlineStar.is-starred:hover,
.dshAnnoOutline button.dshAnnoOutlineStar.is-starred:focus-visible {
  color: var(--dshAnnoStarBar);
  background: color-mix(in srgb, var(--dshAnnoStarBar) 18%, transparent);
}
.dshAnnoOutlineBody {
  min-height: 0; overflow-y: auto; overscroll-behavior: contain;
  scrollbar-width: thin; scroll-behavior: smooth;
}
.dshAnnoOutlineTurn { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dshAnnoOutlineResponse {
  color: var(--dsw-alias-label-caption, var(--dshAnnoUiMuted));
  font: var(--dsw-font-xxs-12, 12px/1.45 var(--dsw-font-family, system-ui));
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical;
  overflow: hidden; overflow-wrap: anywhere;
}
.dshAnnoOutlineResponse + .dshAnnoOutlineItems { margin-top: 6px; padding: 0; }
.dshAnnoOutlineHeading { position: relative; padding-inline-start: 6px; min-width: 0; }
.dshAnnoOutlineHeading.is-level-2 { margin-inline-start: 10px; }
.dshAnnoOutlineHeading.is-level-3 { margin-inline-start: 20px; }
.dshAnnoOutlineHeading.is-active::before {
  content: ''; position: absolute; inset: 4px auto auto 0; width: 2px; height: 14px;
  border-radius: 1px; background: var(--dshAnnoUiBlue);
}
.dshAnnoOutline button.dshAnnoOutlineHeadingText {
  display: block; width: 100%; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; text-align: start; padding: 2px 4px;
  font: var(--dsw-font-xxs-12, 12px/18px var(--dsw-font-family, system-ui));
  color: var(--dsw-alias-label-secondary, var(--dshAnnoUiMuted));
}
.dshAnnoOutlineHeading.is-level-1 .dshAnnoOutlineHeadingText {
  font-weight: 600; color: var(--dsw-alias-label-primary, var(--dshAnnoUiInk));
}
.dshAnnoOutlineHeading.is-active .dshAnnoOutlineHeadingText {
  color: var(--dsw-alias-label-primary, var(--dshAnnoUiInk));
}
/* Follow-up human inputs within the same turn, interleaved with headings. */
.dshAnnoOutlineUserInput { position: relative; min-width: 0; margin-top: 2px; }
.dshAnnoOutline button.dshAnnoOutlineUserInputText {
  display: flex; align-items: baseline; gap: 5px; width: 100%; max-width: 100%;
  padding: 2px 6px; text-align: start; border-radius: var(--dsw-radius-sm, 4px);
  font: var(--dsw-font-xxs-12, 12px/18px var(--dsw-font-family, system-ui));
  color: var(--dsw-alias-label-primary, var(--dshAnnoUiInk));
  background: color-mix(in srgb, var(--dshAnnoUiBlue) 7%, transparent);
}
.dshAnnoOutline button.dshAnnoOutlineUserInputText:hover {
  background: color-mix(in srgb, var(--dshAnnoUiBlue) 14%, transparent);
}
.dshAnnoOutlineUserInputMark {
  flex: none; font-size: 11px; line-height: 18px;
  color: var(--dshAnnoUiBlue); opacity: .85;
}
.dshAnnoOutlineUserInputLabel {
  display: block; flex: 1 1 auto; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dshAnnoOutlineItems { padding: 2px 4px 3px; }
.dshAnnoOutlinePills { display: flex; flex-wrap: wrap; gap: 4px; }
.dshAnnoOutlinePills[hidden] { display: none; }
.dshAnnoOutline button.dshAnnoOutlineItem {
  padding: 1px 6px; border-radius: 999px; font: 11px/1.4 ui-monospace, monospace;
  color: color-mix(in srgb, var(--dshAnnoUiKind) 52%, var(--dshAnnoUiInk));
  border: 1px solid color-mix(in srgb, var(--dshAnnoUiKind) 40%, transparent);
  background: color-mix(in srgb, var(--dshAnnoUiKind) 13%, transparent);
}
.dshAnnoOutline button.dshAnnoOutlineItem:hover {
  background: color-mix(in srgb, var(--dshAnnoUiKind) 23%, transparent);
}
.dshAnnoOutline button.dshAnnoOutlineDisclosure {
  display: inline-flex; align-items: center; gap: 6px; padding: 1px 6px; border-radius: 999px;
  color: var(--dshAnnoUiMuted); background: var(--dshAnnoUiHover);
}
.dshAnnoOutlineDisclosure::after { content: '▸'; color: var(--dshAnnoUiTertiary); }
.dshAnnoOutlineDisclosure[aria-expanded="true"]::after { content: '▾'; }
.dshAnnoOutlineDisclosure[aria-expanded="true"] + .dshAnnoOutlinePills { margin-top: 4px; }
.dshAnnoOutlineBadge { display: inline-flex; align-items: center; gap: 3px; font-variant-numeric: tabular-nums; }
.dshAnnoOutlineEmpty {
  color: var(--dsw-alias-label-caption, var(--dshAnnoUiMuted));
  font: var(--dsw-font-xxs-12, 12px/18px var(--dsw-font-family, system-ui));
}
/* One weak line in the card body for a turn that is still only an outline
   entry; the tick (or the title) loads it before jumping. */
.dshAnnoOutlineLoadHint {
  margin-top: 4px; color: var(--dsw-alias-label-caption, var(--dshAnnoUiTertiary));
  opacity: .72; font: var(--dsw-font-xxs-12, 12px/1.45 var(--dsw-font-family, system-ui));
  overflow-wrap: anywhere;
}
/* Native plugin settings page (plugins.bundle.config slot). */
.dshAnnoSettings {
  display: flex; flex-direction: column; gap: 16px; max-width: 680px;
  font: 13px/1.5 var(--dsw-font-family, system-ui);
  color: var(--dsw-alias-label-primary, inherit);
}
.dshAnnoSettingsHead {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding-bottom: 12px; border-bottom: 1px solid var(--dsw-alias-border-l1, #444);
}
.dshAnnoSettingsHeadInfo { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dshAnnoSettingsTitleRow { display: flex; align-items: baseline; gap: 8px; }
.dshAnnoSettingsTitle { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary, inherit); }
.dshAnnoSettingsVersion, .dshAnnoSettingsSub {
  font-size: 12px; color: var(--dsw-alias-label-tertiary, #888);
}
.dshAnnoSettingsReset {
  flex: none; border: 1px solid var(--dsw-alias-border-l2, #555); border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
  font: inherit; font-size: 12px; padding: 4px 10px; cursor: pointer;
}
.dshAnnoSettingsReset:hover {
  background: var(--dsw-alias-interactive-bg-hover, #ffffff12);
  color: var(--dsw-alias-label-primary, inherit);
}
.dshAnnoSettingsGroup { display: flex; flex-direction: column; gap: 8px; }
.dshAnnoSettingsGroupTitle {
  margin: 0; font-size: 12px; font-weight: 600;
  color: var(--dsw-alias-label-secondary, #aaa);
}
.dshAnnoSettingsList {
  display: flex; flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l1, #444); border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, transparent);
}
.dshAnnoSettingsRow {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 10px 12px;
}
.dshAnnoSettingsRow + .dshAnnoSettingsRow {
  border-top: 1px solid var(--dsw-alias-border-l1, #444);
}
.dshAnnoSettingsMeta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dshAnnoSettingsLabel { font-size: 13px; color: var(--dsw-alias-label-primary, inherit); }
.dshAnnoSettingsDesc { font-size: 12px; color: var(--dsw-alias-label-tertiary, #888); }
.dshAnnoSettingsCtrl { flex: none; display: inline-flex; align-items: center; gap: 8px; }
.dshAnnoSettingsNumCtrl { display: inline-flex; align-items: center; gap: 6px; }
.dshAnnoSettingsPresets { display: inline-flex; align-items: center; gap: 3px; }
.dshAnnoSettingsPresetBtn {
  border: 1px solid var(--dsw-alias-border-l2, #555); border-radius: 4px;
  background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
  font: inherit; font-size: 11px; line-height: 1.3; padding: 2px 6px; cursor: pointer;
  font-variant-numeric: tabular-nums;
}
.dshAnnoSettingsPresetBtn:hover {
  background: var(--dsw-alias-interactive-bg-hover, #ffffff12);
  color: var(--dsw-alias-label-primary, inherit);
}
.dshAnnoSettingsPresetBtn.is-active {
  border-color: var(--dshAnnoAccent); color: var(--dshAnnoAccent);
  background: color-mix(in srgb, var(--dshAnnoAccent) 12%, transparent);
}
.dshAnnoSettingsInput {
  width: 74px; padding: 4px 8px; border-radius: 6px; text-align: right;
  border: 1px solid var(--dsw-alias-border-l2, #555);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit; font-size: 12px; font-variant-numeric: tabular-nums;
}
.dshAnnoSettingsInput:focus { outline: none; border-color: var(--dshAnnoAccent); }
.dshAnnoSettingsUnit {
  min-width: 18px; font-size: 11px; color: var(--dsw-alias-label-tertiary, #888);
}
.dshAnnoSettingsSwitch {
  position: relative; width: 34px; height: 20px; padding: 0; border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, #555);
  background: var(--dsw-alias-interactive-bg-hover, #ffffff18);
  cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease;
}
.dshAnnoSettingsSwitch.is-on {
  border-color: var(--dshAnnoAccent); background: var(--dshAnnoAccent);
}
.dshAnnoSettingsSwitchThumb {
  position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: #fff; transition: transform 140ms ease;
}
.dshAnnoSettingsSwitch.is-on .dshAnnoSettingsSwitchThumb { transform: translateX(14px); }
@keyframes dshAnnoOutlineEnter {
  from { opacity: 0; transform: translateX(-4px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes dshAnnoOutlineTickBusy {
  0%, 100% { opacity: 1; }
  50% { opacity: .35; }
}
@media (prefers-reduced-motion: reduce) {
  sup.dshAnnoTag.dshAnnoFormulaTag,
  .dshAnnoStagingCapsule,
  .dshAnnoOutlineTick::before,
  .dshAnnoOutlineTick.is-busy::before,
  .dshAnnoOutlineCard,
  .dshAnnoOutline button.dshAnnoOutlineIconBtn,
  .dshAnnoSettingsSwitch,
  .dshAnnoSettingsSwitchThumb { transition: none; animation: none; }
  .dshAnnoOutlineBody { scroll-behavior: auto; }
}
`;
function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  var style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLE_SHEET;
  document.head.appendChild(style);
}
