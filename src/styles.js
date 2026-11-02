// Quiet reading chrome; all colors follow the host theme.
var CSS = `
:root { --dshAnnoAccent: var(--dsw-alias-brand-primary, #2d99ff); }
[data-dsh-annotate], [data-dsh-annotate] * { box-sizing: border-box; }
.dshAnnoMark { border-bottom: 1.5px dashed var(--dshAnnoAccent); cursor: pointer; }
.dshAnnoMark:hover { background: color-mix(in srgb, var(--dshAnnoAccent) 12%, transparent); }
.dshAnnoFlash { background: color-mix(in srgb, var(--dshAnnoAccent) 28%, transparent) !important; }
sup.dshAnnoTag { color: var(--dshAnnoAccent); font: 600 10px/1 var(--dsw-font-family, system-ui);
  margin-left: 3px; vertical-align: super; white-space: nowrap; user-select: none; cursor: pointer; }
sup.dshAnnoTag[data-dsh-anno-type="note"] { color: var(--dsw-alias-label-secondary, #aaa); }
sup.dshAnnoTag.dshAnnoMulti { text-decoration: underline dotted; }
.dshAnnoAtomic.katex-display { position: relative; }
.dshAnnoDisplayTags { position: absolute; right: 0; top: 0; display: inline-flex; gap: 3px;
  font-family: var(--dsw-font-family, system-ui); }
.dshAnnoDisplayTags > sup.dshAnnoTag { position: static; }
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
.dshAnnoTipNote, .dshAnnoTipContext { white-space: pre-wrap; overflow-wrap: anywhere; }
.dshAnnoTipContext { margin-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1, #444);
  padding-top: 6px; color: var(--dsw-alias-label-secondary, #aaa); font-size: 12px; }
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
.dshAnnoQuoteNote { color: inherit; }
.dshAnnoQuoteNote > div { color: inherit; }
.dshAnnoRich .dshAnnoQuoteBlock p:first-child { margin-top: 0; }
.dshAnnoRich .dshAnnoQuoteBlock p:last-child { margin-bottom: 0; }
.dshAnnoRich .dshAnnoQuoteOrigin > div > :last-child { margin-bottom: .2em; }
.dshAnnoRichPart { margin: .45em 0; }
`;
function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  var style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}
