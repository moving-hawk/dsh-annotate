// Ambient declarations for the concatenated browser bundle and the core domain
// model shared by the `src/*.js` fragments.
//
// `scripts/build.mjs` concatenates every `src/*.js` fragment into one factory
// body, so those fragments are classic scripts rather than modules: they share
// a single global scope and the bundle injects a small set of outer bindings.
// This file mirrors that scope for `tsc --noEmit` (and for JSDoc `@type` reuse).
//
// Note: `module`, `exports` and `require` are already declared by
// `@types/node`'s globals; redeclaring them here would be a duplicate
// definition, so the bundle-specific additions are `React` and `h` only.

/** The React namespace object injected by the plugin loader. */
declare var React: any;

/** `React.createElement` shortcut injected by the bundle factory. */
declare var h: any;

/** One shipped UI language. `src/i18n.js` falls back from `zh` to `en` per key. */
type I18nLocale = 'zh' | 'en';

/** Variables substituted into a `t()` template (`{name}` slots). */
type I18nVars = Record<string, string | number>;

/** One persisted annotation record (the store's unit of history). */
interface AnnotationAnchor {
  /** Verbatim text of the selected passage. */
  quote: string;
  /** Turn the passage was selected in (1-based). */
  sourceTurn?: number;
  /** Which side authored the passage. */
  role?: 'assistant' | 'user';
  /** Nearest preceding heading, when the passage sits below one. */
  heading?: string;
  /** 1-based index of the body block inside the reply. */
  blockIndex?: number;
  /** Prefix context used to disambiguate repeated quotes. */
  prefix?: string;
  /** Suffix context used to disambiguate repeated quotes. */
  suffix?: string;
  /** Normalized character offsets inside the rendered row, when available. */
  start?: number;
  end?: number;
  /** Set when the selection lived inside a KaTeX formula. */
  tex?: string;
  formula?: boolean;
  /** Synthetic reader anchors: block kind recorded by the trigger. */
  kind?: string;
  /** Synthetic reader anchors: Markdown that renders when the turn is unloaded. */
  fallbackMarkdown?: string;
}

/** One display-formula clip as published by the host `annotateFormulas` projection. */
interface FormulaProjectionEntry {
  /** Canonical clip id `F<turn>-<index>` (referenced as `!F2-1!`). */
  id: string;
  /** 1-based assistant turn the formula belongs to. */
  turn: number;
  /** 1-based ordinal of the display formula inside that turn. */
  index: number;
  /** Session seq of the turn's `turn/start` (target for `loadThrough`). */
  seq?: number;
  /** Session seq of the `assistant/message` that carried the formula. */
  messageSeq?: number;
  /** TeX source with the outer display delimiters removed. */
  tex: string;
  /** Short summary of the ordinary prose line directly above the formula. */
  lead: string;
}

/** A formula clip after merging the host projection with the live DOM. */
interface FormulaEntry extends FormulaProjectionEntry {
  sourceTurn: number;
  /** Chat node key of the assistant row currently holding the formula. */
  messageKey: string;
  /** Live `.katex-display` element, when the turn is mounted. */
  element: Element | null;
}

/** Two-source formula registry for one decoration pass. */
interface FormulaRegistry {
  map: Map<string, FormulaEntry>;
  rows: Map<string, FormulaEntry[]>;
}

/** A question (no `N` prefix) or a note (`N` prefix) tag in one turn. */
interface AnnotationItem {
  /** Canonical tag id: `turn-c` for questions, `Nturn-c` for notes. */
  id: string;
  /** 1-based turn the annotation belongs to. */
  turn: number;
  /** 1-based ordinal inside its (turn, type) group. */
  c: number;
  type: 'note' | 'question';
  anchor: AnnotationAnchor;
  /** Note body; questions carry the user's comment after sending. */
  note?: string;
  /** Ids of earlier versions this annotation revises. */
  previousTags?: string[];
  /** Epoch millis of creation; used for stable ordering and renumbering. */
  createdAt?: number;
  /** Epoch millis of the last note edit. */
  updatedAt?: number;
  /** Epoch millis of the send that consumed a question. */
  sentAt?: number;
  /**
   * 1-based user turn that actually sent a question. It can be later than the
   * annotated turn (`turn`), so a fork must compare this field with its cut.
   */
  sentTurn?: number;
  /** Extra runtime fields recorded by the UI (resolved DOM info, etc.). */
  [extra: string]: any;
}

/** Persisted store payload for one session. */
interface AnnotationStoreData {
  version?: number;
  items: AnnotationItem[];
  counters: Record<string, number>;
}

/** The annotation store returned by `createStore()`. */
interface AnnotationStore {
  sessionId(): string | null;
  version(): number;
  load(id: string | null): void;
  list(): AnnotationItem[];
  get(id: string): AnnotationItem | null;
  pending(): AnnotationItem[];
  nextTag(turn: number, type: 'note' | 'question'): { turn: number; c: number; id: string };
  add(entry: AnnotationItem): AnnotationItem;
  updateNote(id: string, note: string): boolean;
  remove(id: string): false | Record<string, string>;
  renumberTurn(turn: number, type: 'note' | 'question'): false | Record<string, string>;
  markSent(
    target: string[] | Map<string, number> | Record<string, number>,
    sentTurn?: number
  ): boolean;
  subscribe(fn: () => void): () => void;
}

/** Parsed `!N-M!` scope inside a composer draft. */
interface DraftScope {
  id: string;
  type: 'note' | 'question';
  comment: string;
}

/** One human user/steering input captured inside a turn for the outline. */
interface OutlineHumanInputNode {
  id: string;
  text: string;
  kind: 'user' | 'steering';
  messageKey: string;
  sourceTurn?: number;
  element: Element | null;
  domOrder?: number | null;
  [extra: string]: any;
}

/** One matched heading node inside the annotation outline tree. */
interface OutlineHeadingNode {
  id: string;
  /** Heading level 1-3. */
  level: number;
  text: string;
  messageKey: string;
  sourceTurn: number;
  element: Element | null;
  /** Normalized scroll ratio (0-1) of the heading, when measured. */
  ratio: number | null;
  domOrder?: number | null;
  items: AnnotationItem[];
  counts: Record<string, number>;
  [extra: string]: any;
}

/** A turn as published by the official outline snapshot. */
interface OutlineTurn {  number?: number | { turn: number };
  seq?: number;
  key?: string;
  id?: string;
  title?: string;
  label?: string;
  status?: string;
  kind?: string;
  role?: string;
  agent?: string;
  source?: string;
  blocks?: any[];
  content?: any[];
  humanInputs?: OutlineHumanInputNode[];
  questions?: any[];
  notes?: any[];
  items?: any[];
  [extra: string]: any;
}
