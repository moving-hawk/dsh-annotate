// ============================== §i18n runtime ==============================
// Zero-dependency localization for the plugin's own browser UI. Text that the
// user reads (labels, tooltips, hints, toasts, empty states) goes through `t()`;
// protocol tokens never do. `!N-M!`, `!Fn-m!`, `!all!`, `!NN-M!` and the
// serialized `（历史批注：!N-M!）` marker are read back by the send codec on
// both sides, so they are data, not copy: translating them would break draft
// scopes, sent-comment extraction and stored history.
//
// Two dictionaries carry identical key sets. Lookup walks the active language,
// then English, then the key itself, so a missing translation degrades to
// readable English instead of an empty label.
var I18N_DICTS = {
  zh: {
    // ---- shared: units and source locations ----
    'unit.ms': 'ms',
    'unit.px': 'px',
    'unit.vh': 'vh',
    'unit.chars': '字',
    'unit.items': '条',
    'core.turnLocation': '第{turn}轮',
    'core.roleUser': '你',
    'core.roleAssistant': '助手',
    'core.heading': '「{heading}」',
    'core.bodyBlock': '第{index}个正文块',

    // ---- native plugin settings page ----
    'settings.title': '批注插件设置',
    'settings.sub': '更改即时生效并保存在当前浏览器中',
    'settings.reset': '恢复默认',
    'settings.presetsAria': '{label} 预设',
    'settings.range': '（范围 {min}–{max}{unit}）',
    'settings.group.hover': '悬停预览',
    'settings.group.outline': 'Navigator 导览',
    'settings.group.pickerReader': '补全与阅读器',
    'settings.field.enableFormulaHover.label': '启用公式引用悬停预览',
    'settings.field.enableFormulaHover.desc': '悬停 !Fn-m! 引用胶囊时弹出公式与上下文预览',
    'settings.field.enableOutlineHover.label': '启用 Navigator 批注悬停预览',
    'settings.field.enableOutlineHover.desc': '悬停左侧大纲批注标签时弹出原文与笔记摘要',
    'settings.field.hoverDelayMs.label': '悬停预览延迟',
    'settings.field.hoverDelayMs.desc': '鼠标停留多久后弹出预览，设为 0 可即时弹出',
    'settings.field.hoverContextLimit.label': '悬停上下文长度',
    'settings.field.hoverContextLimit.desc': '悬停预览中上下文与摘录的最大字符数（与侧栏偏好条同步）',
    'settings.field.outlineCollapseThreshold.label': '单组批注折叠阈值',
    'settings.field.outlineCollapseThreshold.desc': '同一轮次或标题下批注达到该数量时自动折叠为计数胶囊',
    'settings.field.outlineResponseLimit.label': '卡片回复摘要长度',
    'settings.field.outlineResponseLimit.desc': '大纲卡片中轮次回复与输入摘要的最大字符数',
    'settings.field.pickerFormulaLimit.label': '! 补全公式候选上限',
    'settings.field.pickerFormulaLimit.desc': '输入 ! 或 !F 时最多展示的行间公式候选数量',
    'settings.field.readerMaxWidth.label': '原文阅读器最大宽度',
    'settings.field.readerMaxWidth.desc': '并排 Markdown 原文阅读浮窗的最大宽度',
    'settings.field.readerMaxHeightVh.label': '原文阅读器最大高度',
    'settings.field.readerMaxHeightVh.desc': '并排原文阅读浮窗占视口高度的最大百分比',

    // ---- annotation history sidebar ----
    'history.title': '批注历史',
    'history.tabTitle': '批注',
    'history.guideTitle': '批注历史',
    'history.guideDesc': '查看本会话的追问历史与笔记',
    'history.tab.current': '待发送',
    'history.tab.questions': '全部追问历史',
    'history.tab.notes': '全部笔记',
    'history.groupCount': '{count} 条',
    'history.totalCount': '{total} 条',
    'history.pendingCount': ' · {pending} 条待发送',
    'history.copyQuestion': '已复制 {tag}，粘贴到输入框即可引用',
    'history.copyNote': '已复制 {tag}，粘贴到输入框将转为待发送追问',
    'history.copyFailed': '复制失败，请手动复制',
    'history.copyAllDone': '已复制 !all!，粘贴到输入框即可引用全部待发送追问',
    'history.readSourceAria': '阅读原文',
    'history.readSourceTitle': '并排阅读原文（也可右键条目）',
    'history.copyTagAria': '复制引用编号',
    'history.copyTagTitle': '复制引用编号 !{id}!',
    'history.editNote': '编辑笔记',
    'history.deleteNote': '删除笔记并重排该轮编号',
    'history.deleteQuestion': '删除追问并重排该轮编号',
    'history.jumpToSource': '跳到原文',
    'history.overlap': '重叠',
    'history.jumpToOverlap': '跳到这条重叠批注',
    'history.save': '保存',
    'history.cancel': '取消',
    'history.kindNote': '笔记',
    'history.kindQuestion': '追问',
    'history.itemOrigin': '{kind} · 原文第{turn}轮',
    'history.pendingBadge': '待发送',
    'history.prefLabel': '悬停上下文',
    'history.prefGroupAria': '悬停上下文长度',
    'history.searchAria': '搜索批注',
    'history.searchPlaceholder': '搜索编号 / 轮次 / 原文 / 笔记',
    'history.clearSearch': '清除搜索',
    'history.matchCount': '匹配 {visible} / {total}',
    'history.emptyCurrent': '还没有待发送追问或当前回复笔记。选中正文即可添加。',
    'history.emptyQuestions': '还没有已发送的追问。在输入框引用追问后发送，这里会出现记录与你的 comment。',
    'history.emptyNotes': '还没有笔记。选中正文后点「笔记」写下一条。',
    'history.noMatch': '未找到匹配的批注',
    'history.currentNotesGroup': '本轮笔记 · 第 {turn} 轮',
    'history.pendingGroup': '待发送追问',
    'history.turnReply': '第 {turn} 轮回复',
    'history.hint': '输入 !2-1! 引用 · 批量 !all! / !2-*! / !2-[1-3]! · 笔记转追问 !N1-1!',
    'history.copyAllTitle': '复制 !all!',
    'history.copyAllLabel': '复制 !all!',
    'history.shortcutLabel': '开关批注历史',
    'history.unavailable': '当前会话不可用',
    'history.sidebarOpenFailed': '无法打开批注侧栏',

    // ---- left Navigator rail ----
    'outline.railLabel': '批注大纲',
    'outline.ticksLabel': '批注轮次',
    'outline.filterOnly': '仅看含批注',
    'outline.filterOnlyActive': '显示全部（当前仅看含批注）',
    'outline.starTurn': '收藏该轮次',
    'outline.unstarTurn': '取消收藏',
    'outline.unstarTurnAria': '取消收藏该轮次',
    'outline.pin': '固定',
    'outline.pinAria': '固定本轮大纲',
    'outline.unpin': '取消固定',
    'outline.officialHide': '隐藏官方轮次导航',
    'outline.officialShow': '显示官方轮次导航（当前已隐藏）',
    'outline.disclosureAria': '{count} 条批注，展开或收起',
    'outline.loadHint': '未加载 · 点击加载并跳转',
    'outline.empty': '本轮没有批注',
    'outline.turnFallback': '第 {turn} 轮',
    'outline.tickAria': '第 {turn} 轮',
    'outline.tickUnloaded': '（未加载，点击加载）',

    // ---- note editor overlay ----
    'editor.editTitle': '编辑笔记 {id}',
    'editor.newTitle': '新建笔记',
    'editor.newMeta': '原文第{turn}轮 · 笔记',
    'editor.placeholder': '写下笔记（不会发送）',
    'editor.hint': 'Ctrl+Enter 保存 · Esc 取消',
    'editor.cancel': '取消',
    'editor.save': '保存',
    'editor.saveFailed': '保存失败：本地存储写入被拒绝，内容仍保留在编辑框',
    'draft.detachFirst': '草稿仍引用这条批注，或当前无法自动改号：先在草稿中删掉相关编号，再删除批注',
    'draft.unreadable': '读不到当前草稿，暂不能删除会改号的批注，请稍后重试',

    // ---- hover tip and cluster chooser ----
    'tip.head': '{kind} {id} · ',
    'tip.note': '{kind} {id} · {text}',
    'tip.pending': '{kind} {id} · 待发送',
    'tip.noNote': '（无专属注释）',
    'tip.noComment': '（无 comment）',
    'chooser.headMany': '这处有 {count} 条批注',
    'chooser.head': '这处批注',
    'chooser.thisTurn': '本轮',
    'chooser.noNote': '（无注释）',
    'chooser.delete': '删除这条批注',

    // ---- selection bar, jumps and deletion hints ----
    'selection.ask': '追问',
    'selection.note': '笔记',
    'selection.copy': '复制',
    'selection.formulaCopied': '该公式选区无法精确转换为源码，已复制完整公式',
    'selection.copyFailed': '复制失败，请使用 Ctrl/Cmd+C',
    'selection.copyHint': '请使用 Ctrl/Cmd+C 复制当前选区',
    'selection.createFailed': '创建失败：本地存储写入被拒绝',
    'jump.formulaUnfoldFailed': '目标公式所在步骤未能展开，请检查折叠状态',
    'jump.formulaMissing': '未找到公式 !{id}!，可能已随会话切换失效',
    'jump.formulaNotLoaded': '目标公式尚未加载，请先向上滚动到第{turn}轮',
    'jump.annoUnfoldFailed': '目标批注所在步骤未能展开，请检查折叠状态',
    'jump.annoNotLoaded': '目标消息尚未加载，请先向上滚动到{location}',
    'delete.multiple': '该处有多个批注，请在侧栏删除',
    'delete.sentQuestion': '已发送追问不能双击删除',

    // ---- composer completion ----
    'picker.noteHint': '笔记 · 选中转为追问',
    'picker.formulaHint': '行间公式',
    'picker.batchLabel': '全部待发送追问',
    'picker.inDraft': '✓ 已在草稿中',
    'picker.popupAria': '批注引用补全',

    // ---- Markdown renderer labels (reader + rich mounting) ----
    'rich.copyLabel': '复制',
    'rich.copiedLabel': '已复制',
    'rich.footnotes': '脚注',

    // ---- source reader ----
    'reader.closeAria': '关闭原文预览',
    'reader.closeTitle': '关闭（Esc 或右键浮窗）',
    'reader.notLoaded': '正文尚未加载，暂时无法预览。',
    'reader.rendererUnavailable': '官方正文渲染器不可用，暂时无法预览。',

    // ---- staging capsule bar and composer chip × ----
    'staging.insertAria': '插入 {id}',
    'staging.insertedSuffix': '（已在草稿中）',
    'staging.deleteAria': '删除引用 {id}',
    'chip.removeFormula': '移除这条公式引用',
    'chip.removeQuestion': '删除这条追问引用',

    // ---- host service warnings ----
    'host.shortcutUnavailable': 'dsh-annotate: 历史快捷键不可用；请在「设置 → 快捷键」中重新绑定'
  },
  en: {
    // ---- shared: units and source locations ----
    'unit.ms': 'ms',
    'unit.px': 'px',
    'unit.vh': 'vh',
    'unit.chars': 'chars',
    'unit.items': 'items',
    'core.turnLocation': 'Turn {turn}',
    'core.roleUser': 'you',
    'core.roleAssistant': 'assistant',
    'core.heading': '“{heading}”',
    'core.bodyBlock': 'body block {index}',

    // ---- native plugin settings page ----
    'settings.title': 'Annotation plugin settings',
    'settings.sub': 'Changes apply immediately and are saved in this browser',
    'settings.reset': 'Restore defaults',
    'settings.presetsAria': '{label} presets',
    'settings.range': '(range {min}–{max} {unit})',
    'settings.group.hover': 'Hover previews',
    'settings.group.outline': 'Navigator guide',
    'settings.group.pickerReader': 'Completion and reader',
    'settings.field.enableFormulaHover.label': 'Formula reference hover previews',
    'settings.field.enableFormulaHover.desc': 'Show the formula and its context when hovering a !Fn-m! reference chip',
    'settings.field.enableOutlineHover.label': 'Navigator annotation hover previews',
    'settings.field.enableOutlineHover.desc': 'Show the source passage and note summary when hovering annotation tags in the left outline',
    'settings.field.hoverDelayMs.label': 'Hover preview delay',
    'settings.field.hoverDelayMs.desc': 'How long the pointer must rest before the preview opens; 0 opens it at once',
    'settings.field.hoverContextLimit.label': 'Hover context length',
    'settings.field.hoverContextLimit.desc': 'Maximum characters of context and excerpt in a hover preview (kept in sync with the sidebar preference bar)',
    'settings.field.outlineCollapseThreshold.label': 'Group collapse threshold',
    'settings.field.outlineCollapseThreshold.desc': 'Collapse this many annotations under one turn or heading into a count chip',
    'settings.field.outlineResponseLimit.label': 'Card summary length',
    'settings.field.outlineResponseLimit.desc': 'Maximum characters of the turn reply and prompt summary in outline cards',
    'settings.field.pickerFormulaLimit.label': '! completion formula limit',
    'settings.field.pickerFormulaLimit.desc': 'Maximum display-formula candidates offered after typing ! or !F',
    'settings.field.readerMaxWidth.label': 'Source reader maximum width',
    'settings.field.readerMaxWidth.desc': 'Maximum width of the side-by-side Markdown source reader',
    'settings.field.readerMaxHeightVh.label': 'Source reader maximum height',
    'settings.field.readerMaxHeightVh.desc': 'Maximum percentage of the viewport the side-by-side reader may occupy',

    // ---- annotation history sidebar ----
    'history.title': 'Annotation history',
    'history.tabTitle': 'Annotations',
    'history.guideTitle': 'Annotation history',
    'history.guideDesc': 'Browse this session’s question history and notes',
    'history.tab.current': 'Pending',
    'history.tab.questions': 'All questions',
    'history.tab.notes': 'All notes',
    'history.groupCount': '{count} item(s)',
    'history.totalCount': '{total} item(s)',
    'history.pendingCount': ' · {pending} pending',
    'history.copyQuestion': 'Copied {tag}; paste it into the composer to reference it',
    'history.copyNote': 'Copied {tag}; pasting it into the composer turns it into a pending question',
    'history.copyFailed': 'Copy failed; copy it manually',
    'history.copyAllDone': 'Copied !all!; paste it into the composer to reference every pending question',
    'history.readSourceAria': 'Read source',
    'history.readSourceTitle': 'Read the source side by side (or right-click the row)',
    'history.copyTagAria': 'Copy reference id',
    'history.copyTagTitle': 'Copy reference id !{id}!',
    'history.editNote': 'Edit note',
    'history.deleteNote': 'Delete the note and renumber this turn',
    'history.deleteQuestion': 'Delete the question and renumber this turn',
    'history.jumpToSource': 'Jump to source',
    'history.overlap': 'Overlaps',
    'history.jumpToOverlap': 'Jump to this overlapping annotation',
    'history.save': 'Save',
    'history.cancel': 'Cancel',
    'history.kindNote': 'Note',
    'history.kindQuestion': 'Question',
    'history.itemOrigin': '{kind} · from turn {turn}',
    'history.pendingBadge': 'Pending',
    'history.prefLabel': 'Hover context',
    'history.prefGroupAria': 'Hover context length',
    'history.searchAria': 'Search annotations',
    'history.searchPlaceholder': 'Search id / turn / source / note',
    'history.clearSearch': 'Clear search',
    'history.matchCount': 'Matches {visible} / {total}',
    'history.emptyCurrent': 'No pending questions or notes on this reply yet. Select some text to add one.',
    'history.emptyQuestions': 'No sent questions yet. Reference a question in the composer and send it; the record and your comment appear here.',
    'history.emptyNotes': 'No notes yet. Select some text and choose Note to write one.',
    'history.noMatch': 'No matching annotations',
    'history.currentNotesGroup': 'Notes on this reply · turn {turn}',
    'history.pendingGroup': 'Pending questions',
    'history.turnReply': 'Turn {turn} replies',
    'history.hint': 'Type !2-1! to reference · batch !all! / !2-*! / !2-[1-3]! · turn a note into a question with !N1-1!',
    'history.copyAllTitle': 'Copy !all!',
    'history.copyAllLabel': 'Copy !all!',
    'history.shortcutLabel': 'Toggle annotation history',
    'history.unavailable': 'This session is unavailable',
    'history.sidebarOpenFailed': 'Cannot open the annotation sidebar',

    // ---- left Navigator rail ----
    'outline.railLabel': 'Annotation outline',
    'outline.ticksLabel': 'Annotated turns',
    'outline.filterOnly': 'Annotated only',
    'outline.filterOnlyActive': 'Show all (currently annotated only)',
    'outline.starTurn': 'Star this turn',
    'outline.unstarTurn': 'Remove star',
    'outline.unstarTurnAria': 'Remove star from this turn',
    'outline.pin': 'Pin',
    'outline.pinAria': 'Pin this outline',
    'outline.unpin': 'Unpin',
    'outline.officialHide': 'Hide the official turn navigator',
    'outline.officialShow': 'Show the official turn navigator (currently hidden)',
    'outline.disclosureAria': '{count} annotations; expand or collapse',
    'outline.loadHint': 'Not loaded · click to load and jump',
    'outline.empty': 'No annotations in this turn',
    'outline.turnFallback': 'Turn {turn}',
    'outline.tickAria': 'Turn {turn}',
    'outline.tickUnloaded': ' (not loaded; click to load)',

    // ---- note editor overlay ----
    'editor.editTitle': 'Edit note {id}',
    'editor.newTitle': 'New note',
    'editor.newMeta': 'Turn {turn} · note',
    'editor.placeholder': 'Write a note (never sent)',
    'editor.hint': 'Ctrl+Enter saves · Esc cancels',
    'editor.cancel': 'Cancel',
    'editor.save': 'Save',
    'editor.saveFailed': 'Save failed: local storage refused the write; your text is kept',
    'draft.detachFirst': 'The draft still references this annotation, or cannot be renumbered right now: remove those IDs from the draft, then delete',
    'draft.unreadable': 'The current draft cannot be read, so a renumbering delete is refused for now; try again shortly',

    // ---- hover tip and cluster chooser ----
    'tip.head': '{kind} {id} · ',
    'tip.note': '{kind} {id} · {text}',
    'tip.pending': '{kind} {id} · pending',
    'tip.noNote': '(no note)',
    'tip.noComment': '(no comment)',
    'chooser.headMany': '{count} annotations here',
    'chooser.head': 'Annotation here',
    'chooser.thisTurn': 'This turn',
    'chooser.noNote': '(no note)',
    'chooser.delete': 'Delete this annotation',

    // ---- selection bar, jumps and deletion hints ----
    'selection.ask': 'Ask',
    'selection.note': 'Note',
    'selection.copy': 'Copy',
    'selection.formulaCopied': 'This formula selection cannot be mapped to source exactly; the whole formula was copied',
    'selection.copyFailed': 'Copy failed; use Ctrl/Cmd+C',
    'selection.copyHint': 'Use Ctrl/Cmd+C to copy the current selection',
    'selection.createFailed': 'Create failed: local storage refused the write',
    'jump.formulaUnfoldFailed': 'The step holding the target formula did not expand; check the collapsed state',
    'jump.formulaMissing': 'Formula !{id}! was not found; it may be gone after a session switch',
    'jump.formulaNotLoaded': 'The target formula is not loaded yet; scroll up to turn {turn} first',
    'jump.annoUnfoldFailed': 'The step holding the target annotation did not expand; check the collapsed state',
    'jump.annoNotLoaded': 'The target message is not loaded yet; scroll up to {location} first',
    'delete.multiple': 'Several annotations here; delete one from the sidebar',
    'delete.sentQuestion': 'A sent question cannot be deleted by double-clicking',

    // ---- composer completion ----
    'picker.noteHint': 'Note · selecting turns it into a question',
    'picker.formulaHint': 'Display formula',
    'picker.batchLabel': 'All pending questions',
    'picker.inDraft': '✓ already in draft',
    'picker.popupAria': 'Annotation reference completion',

    // ---- Markdown renderer labels (reader + rich mounting) ----
    'rich.copyLabel': 'Copy',
    'rich.copiedLabel': 'Copied',
    'rich.footnotes': 'Footnotes',

    // ---- source reader ----
    'reader.closeAria': 'Close the source preview',
    'reader.closeTitle': 'Close (Esc or right-click the card)',
    'reader.notLoaded': 'The message body is not loaded yet, so there is nothing to preview.',
    'reader.rendererUnavailable': 'The official Markdown renderer is unavailable, so preview is not possible.',

    // ---- staging capsule bar and composer chip × ----
    'staging.insertAria': 'Insert {id}',
    'staging.insertedSuffix': ' (already in draft)',
    'staging.deleteAria': 'Remove reference {id}',
    'chip.removeFormula': 'Remove this formula reference',
    'chip.removeQuestion': 'Remove this question reference',

    // ---- host service warnings ----
    'host.shortcutUnavailable': 'dsh-annotate: history shortcut unavailable; rebind it in Settings → Shortcuts'
  }
};
var I18N_FALLBACK = 'en';
var I18N_PLACEHOLDER_RE = /\{([A-Za-z0-9_]+)\}/g;
// Resolved language for this document. `null` means "not detected yet"; the
// explicit selection (setLocale / a host locale/change) wins over detection.
/** @type {I18nLocale|null} */
var i18nLocale = null;
/** @type {''|I18nLocale} */
var i18nExplicit = '';
/**
 * Live reader for the host locale service, installed by `bindHostLocale`. It is a
 * function rather than a copied value because the client locale plugin can
 * publish its snapshot after this module loads.
 * @type {null|function(): string}
 */
var i18nHostReader = null;
var i18nListeners = new Set();

// BCP 47-style tag to one of the shipped dictionaries. Chinese keeps its own
// language (any region); every other tag reads as English, the DSH fallback.
/**
 * @param {string} value - BCP 47-style language tag (region and script allowed).
 * @returns {''|I18nLocale} the shipped locale, or `''` for an empty tag.
 */
function normalizeLocale(value) {
  var tag = String(value == null ? '' : value).trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return '';
  return /^zh\b/.test(tag) ? 'zh' : 'en';
}

function i18nDocumentLang() {
  if (typeof document === 'undefined' || !document || !document.documentElement) return '';
  var element = document.documentElement;
  var lang = element.lang;
  if (!lang && typeof element.getAttribute === 'function') lang = element.getAttribute('lang');
  return String(lang == null ? '' : lang).trim();
}

function i18nBrowserLanguage() {
  if (typeof navigator === 'undefined' || !navigator) return '';
  var list = navigator.languages;
  if (list && list.length) return String(list[0] == null ? '' : list[0]);
  return String(navigator.language == null ? '' : navigator.language);
}

// A coherent browser environment: `window.document` is the document this module
// sees. Test doubles that inject a synthetic document without a matching window
// (or the plain Node process, where `navigator` exists but no DOM does) are not
// browsers, so they never import the machine's language into the UI.
function i18nBrowserEnvironment() {
  if (typeof window === 'undefined' || !window) return false;
  if (typeof document === 'undefined' || !document || !document.documentElement) return false;
  return window.document === document;
}

// Priority 1: the active language published by the host locale service.
/**
 * @returns {''|I18nLocale} the shipped locale the host service reports, if any.
 */
function i18nHostLocale() {
  if (typeof i18nHostReader !== 'function') return '';
  try {
    return normalizeLocale(i18nHostReader());
  } catch (_) {
    return '';
  }
}

// Detection order: the host locale service, then `<html lang>`, then the browser
// language list. Without a browser (the Node unit-test environment) detection
// keeps Chinese: there is no reader preference to honor, and the shipped
// dictionary must not depend on the machine's locale.
/**
 * @returns {I18nLocale} the locale implied by the host service, `<html lang>`, the
 *     browser language list, or Chinese when none of them applies.
 */
function detectLocale() {
  var hostLocale = i18nHostLocale();
  if (hostLocale) return hostLocale;
  var documentLanguage = normalizeLocale(i18nDocumentLang());
  if (documentLanguage) return documentLanguage;
  if (i18nBrowserEnvironment()) return normalizeLocale(i18nBrowserLanguage()) || 'zh';
  return 'zh';
}

function notifyLocale() {
  var list = Array.from(i18nListeners);
  for (var i = 0; i < list.length; i++) {
    try {
      list[i]();
    } catch (_) {
    }
  }
}

/**
 * @returns {I18nLocale} the active UI language.
 */
function getLocale() {
  if (i18nExplicit) return i18nExplicit;
  // Read the host service on every call so a late snapshot (or a change that
  // arrives before the observer exists) is honored without a second detection.
  var hostLocale = i18nHostLocale();
  if (hostLocale) return hostLocale;
  if (!i18nLocale) i18nLocale = detectLocale();
  return i18nLocale;
}

// Explicit selection. `zh`/`en` (or any tag that normalizes to them) becomes the
// active language until the host service announces another one; a falsy argument
// drops the selection and re-detects.
/**
 * @param {string} locale - language tag; falsy re-detects from the environment.
 * @returns {I18nLocale} the active UI language after the call.
 */
function setLocale(locale) {
  var next = normalizeLocale(locale);
  if (!next) {
    i18nExplicit = '';
    i18nLocale = null;
    return getLocale();
  }
  var changed = next !== getLocale();
  i18nExplicit = next;
  i18nLocale = next;
  if (changed) notifyLocale();
  return next;
}

/**
 * @param {function(): void} listener - called after every language switch.
 * @returns {function(): void} idempotent unsubscribe.
 */
function subscribeLocale(listener) {
  if (typeof listener !== 'function') return function() {};
  var entry = function() {
    listener();
  };
  i18nListeners.add(entry);
  return function() {
    i18nListeners.delete(entry);
  };
}

function i18nInterpolate(text, vars) {
  if (!vars) return text;
  return String(text).replace(I18N_PLACEHOLDER_RE, function(match, name) {
    var value = vars[name];
    return value == null ? match : String(value);
  });
}

// Translate one key. Missing keys fall back to English, then to the key itself,
// so a rendering path never shows an empty label.
/**
 * @param {string} key - dictionary key (dotted namespace).
 * @param {I18nVars} [vars] - `{name}` substitutions.
 * @returns {string} the translated text, never empty for a known key.
 */
function t(key, vars) {
  var name = String(key == null ? '' : key);
  var dict = I18N_DICTS[getLocale()] || I18N_DICTS.zh;
  var text = dict[name];
  if (text == null) text = I18N_DICTS[I18N_FALLBACK][name];
  if (text == null) return name;
  return i18nInterpolate(text, vars);
}

// Track the host locale service and `<html lang>` for live switching. Every
// handle goes through `lifetime`, so a session switch or plugin teardown drops
// the subscription, the observer and the listener set without leaks.
/**
 * @param {any} ctx - client context; `ctx.locale` is optional.
 * @param {any} lifetime - `createLifetime()` owner for every registered handle.
 * @returns {function(): void} releases the subscription, observer and listener set.
 */
function bindHostLocale(ctx, lifetime) {
  var disposers = [];
  // The returned release runs at most once: it is handed to both the caller and
  // `lifetime`, and popping an already drained `disposers` would silently depend
  // on every host unsubscribe being idempotent.
  var released = false;
  function track(dispose) {
    if (typeof dispose !== 'function') return;
    disposers.push(dispose);
    if (lifetime && typeof lifetime.add === 'function') lifetime.add(dispose);
  }
  function hostActive() {
    try {
      if (!ctx || !ctx.locale || typeof ctx.locale.getSnapshot !== 'function') return '';
      var snapshot = ctx.locale.getSnapshot();
      return snapshot && snapshot.active ? String(snapshot.active) : '';
    } catch (_) {
      return '';
    }
  }
  // The reader stays installed until release: `getLocale()` consults it before
  // anything else, including when the locale plugin publishes after this module.
  var reader = function() { return hostActive(); };
  i18nHostReader = reader;
  if (ctx && typeof ctx.on === 'function') {
    try {
      track(ctx.on('locale/change', function() {
        // The snapshot is already updated when the event fires; drop any cached
        // detection or local selection (the host is authoritative) and repaint
        // every subscriber.
        i18nExplicit = '';
        i18nLocale = null;
        notifyLocale();
      }));
    } catch (_) {
    }
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document &&
      document.documentElement) {
    try {
      var observer = new MutationObserver(function() {
        if (i18nExplicit) return;
        var next = detectLocale();
        if (next === getLocale()) return;
        i18nLocale = next;
        notifyLocale();
      });
      observer.observe(document.documentElement, {attributes: true, attributeFilter: ['lang']});
      track(function() { observer.disconnect(); });
    } catch (_) {
    }
  }
  return function() {
    if (released) return;
    released = true;
    if (i18nHostReader === reader) i18nHostReader = null;
    i18nLocale = null;
    while (disposers.length) {
      try {
        disposers.pop()();
      } catch (_) {
      }
    }
  };
}

// Labels for the official MarkdownText chrome. Kept a function so the reader and
// every rich mount pick up a locale switch on their next render.
/**
 * @returns {{code: {copyLabel: string, copiedLabel: string}, footnotes: string}}
 *     the label object the official renderer expects.
 */
function richLabels() {
  return {
    code: {copyLabel: t('rich.copyLabel'), copiedLabel: t('rich.copiedLabel')},
    footnotes: t('rich.footnotes')
  };
}
