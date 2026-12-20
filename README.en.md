# dsh-annotate

[简体中文](<README.md>) | English

A DeepSeek Harness (DSH) Web plugin for selection-based questions, local notes, formula references, and a conversation Navigator.

Current version: **v0.18.3** | [Architecture and configuration](<DESIGN.md>) (Chinese) | [Verification baseline and audit summary](<SUMMARY.md>) (Chinese)

---

## Highlights

### Selection questions, notes and two preview layers

Mark any passage in a reply — prose, a formula or a code block — as a question or as a local note (stored only in this browser, never uploaded). The source keeps its underline, **hovering shows an instant preview**, and **right-clicking opens a persistent preview** (a side-by-side Markdown reader). Every pending question is collected into floating capsules above the composer, so marking never interrupts your typing.

![Annotation marks and hover preview](<docs/screenshots/annotation-hover.png>)

### Numbered display formulas and cross-turn references

Display formulas in replies are numbered in the left gutter, and both prompts and replies can reference a specific formula instead of restating it. References support the same **hover preview of the formula and its context** and **right-click persistent preview**; dragging over prose or a formula copies clean text and TeX source.

![Formula numbering and hover preview](<docs/screenshots/formula-clip.png>)

### Conversation Navigator and persistent previews

A floating **Navigator** on the left of the transcript summarizes every turn on a tick rail: star turns, jump across turns, and hover-preview the annotations of each turn in the popover. Right-clicking any annotation or formula badge opens the **persistent preview** (side-by-side Markdown reader). All preferences live in the native DSH plugin settings page and apply immediately.

![Left Navigator and persistent preview](<docs/screenshots/navigator.png>)

---

## Usage

- **Create an annotation / copy**: drag-select reply prose, then **right-click** and choose "Ask / Note / Copy".
- **Reference and send**: click a staging capsule above the composer to insert a reference, or type a standalone `!` in the composer to open the completion popover and search by id, source text, note or formula source (`!turn-index!`, `!Fn-m!`, `!all!`). End the extra comment with a blank line. Clicking a chip `×` inside the composer only removes that draft reference; it never deletes the pending record.
- **Preview and jump**: hovering a badge or reference previews it, a left click jumps to the source, and a **right click opens the persistent preview** (side-by-side Markdown reader).
- **Preferences**: open "Sidebar → Plugins → `dsh-annotate`" in DSH to tune all 9 preferences such as hover delay and collapse threshold; see [DESIGN.md](<DESIGN.md>) (Chinese).

---

## Install and uninstall

### Requirements

- **Node.js** `>= 22`
- **DeepSeek Harness** `>=0.3.0-0 <0.4.0` (current compatibility verification baseline: `0.3.0-rc.4`)

### Install: official DSH CLI (recommended)

```bash
dsh plugin --profile YOUR_PROFILE add @moving-hawk/dsh-annotate
```

- `YOUR_PROFILE` is the target profile name (for example `web`).
- The npm package is `@moving-hawk/dsh-annotate`; the GitHub repository is `moving-hawk/dsh-annotate`.
- Alternative: install from the GitHub source with `dsh plugin --profile YOUR_PROFILE add github:moving-hawk/dsh-annotate` (the full URL `https://github.com/moving-hawk/dsh-annotate` works too).
- `npm run install:plugin -- --profile <name>` only applies to a source checkout (`scripts/` is not included in the npm package).
- Restart DSH after installing.

### Install: DSH Web plugin manager

1. Open DSH Web and go to "**Sidebar → Plugins → Installed**".
2. Click **Add plugin** in the top-right corner, paste `@moving-hawk/dsh-annotate` (or the source URL `https://github.com/moving-hawk/dsh-annotate`), and click **Install**.
3. Click **Enable now** after the installation finishes.

### Uninstall

```bash
dsh plugin --profile YOUR_PROFILE remove @moving-hawk/dsh-annotate
```

Alternatively click uninstall on the "Sidebar → Plugins → `dsh-annotate`" page. Uninstalling never clears the annotations, notes and preferences already stored in this browser's `localStorage`.

---

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
