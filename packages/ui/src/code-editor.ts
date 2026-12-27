// The manager loads this module, and CodeMirror with it, only when a rule opens.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascriptLanguage } from "@codemirror/lang-javascript";
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { EditorState, StateEffect, StateField, Transaction, type Range } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** Lines and columns count from 1. */
export interface Marked {
  line: number;
  column: number | undefined;
}

export interface CodeEditor {
  /** Replaces the text; the editor's undo leaves the change out. */
  setText(text: string): void;
  text(): string;
  mark(marked: Marked | undefined): void;
  focus(): void;
  destroy(): void;
}

export interface CodeEditorOptions {
  text: string;
  label: string;
  describedBy: string;
  onchange(text: string): void;
  onblur(): void;
  onreference(): void;
}

const setMark = StateEffect.define<Marked | undefined>();

const errorMark = Decoration.mark({ class: "cm-rule-error" });
const errorLine = Decoration.line({ class: "cm-rule-error-line" });

const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, transaction) {
    let next = set.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setMark)) continue;
      next = Decoration.none;
      const marked = effect.value;
      if (marked === undefined || marked.line < 1 || marked.line > transaction.state.doc.lines) continue;
      const line = transaction.state.doc.line(marked.line);
      const start = Math.min(line.from + Math.max((marked.column ?? 1) - 1, 0), line.to);
      const word = /^[\w$]+/.exec(line.text.slice(start - line.from))?.[0].length ?? 1;
      const ranges: Range<Decoration>[] = [errorLine.range(line.from)];
      if (start < line.to) ranges.push(errorMark.range(start, Math.min(start + word, line.to)));
      else if (start > line.from) ranges.push(errorMark.range(start - 1, start));
      next = Decoration.set(ranges, true);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "var(--syn-key)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--syn-str)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syn-fn)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--syn-com)", fontStyle: "italic" },
  { tag: [tags.propertyName], color: "var(--text)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], color: "var(--syn-fn)" },
  { tag: tags.invalid, color: "var(--danger)" },
]);

const theme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--text)",
    backgroundColor: "var(--sunk)",
    fontSize: "var(--fs-md)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--mono)",
    fontVariantLigatures: "none",
    lineHeight: "1.6",
  },
  ".cm-content": { caretColor: "var(--text)", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "var(--sunk)", color: "var(--muted)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 14px", minWidth: "2ch" },
  ".cm-activeLine": { backgroundColor: "var(--tint)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--tint)", color: "var(--text)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in srgb, var(--accent) 28%, transparent)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)", outline: "1px solid color-mix(in srgb, var(--accent) 60%, transparent)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "color-mix(in srgb, var(--danger) 25%, transparent)" },
  ".cm-rule-error": { textDecoration: "underline wavy var(--danger)", textUnderlineOffset: "3px", textDecorationSkipInk: "none" },
  ".cm-rule-error-line": { backgroundColor: "color-mix(in srgb, var(--danger) 10%, transparent)" },
});

export function createCodeEditor(parent: HTMLElement, options: CodeEditorOptions): CodeEditor {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.text,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        javascriptLanguage,
        syntaxHighlighting(highlight),
        EditorState.tabSize.of(2),
        indentUnit.of("  "),
        keymap.of([
          {
            key: "Ctrl-Space",
            run: () => {
              options.onreference();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap.filter((binding) => binding.key !== "Mod-Enter"), ...historyKeymap,
        ]),
        marks,
        theme,
        EditorView.contentAttributes.of({ tabindex: "0", "aria-label": options.label, "aria-describedby": options.describedBy, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && update.transactions.some((transaction) => transaction.annotation(Transaction.remote) !== true)) options.onchange(update.state.doc.toString());
          if (update.focusChanged && !update.view.hasFocus) options.onblur();
        }),
      ],
    }),
  });
  return {
    setText(text) {
      if (view.state.doc.toString() === text) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)] });
    },
    text: () => view.state.doc.toString(),
    mark: (marked) => view.dispatch({ effects: setMark.of(marked) }),
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
