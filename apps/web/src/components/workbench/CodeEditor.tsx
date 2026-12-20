import { useEffect, useRef } from 'react'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { HighlightStyle, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { tags } from '@lezer/highlight'

export interface CodeEditorJumpTarget {
  line: number
  seq: number
}

export interface CodeEditorProps {
  value: string
  onChange: (next: string) => void
  readOnly?: boolean
  placeholder?: string
  errorLine?: number | null
  jumpToLine?: CodeEditorJumpTarget | null
  className?: string
}

const setErrorLineEffect = StateEffect.define<number | null>()

const errorLineDeco = Decoration.line({ attributes: { class: 'cm-error-line' } })

function buildErrorLineDeco(doc: EditorState['doc'], line: number | null): DecorationSet {
  if (!line || !Number.isFinite(line) || line < 1 || line > doc.lines) {
    return Decoration.none
  }
  const lineObj = doc.line(Math.floor(line))
  return Decoration.set([errorLineDeco.range(lineObj.from)])
}

const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = tr.docChanged ? decorations.map(tr.changes) : decorations
    for (const effect of tr.effects) {
      if (effect.is(setErrorLineEffect)) {
        next = buildErrorLineDeco(tr.state.doc, effect.value)
      }
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

const sandGoldHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword], color: '#f0a435', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#8fe0a3' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: '#f7d586' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: '#7a6b59', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#f2c46d' },
  { tag: [tags.definition(tags.variableName), tags.variableName], color: '#ebd9be' },
  { tag: [tags.propertyName, tags.attributeName], color: '#dec398' },
  { tag: [tags.typeName, tags.className, tags.self], color: '#e6a83a' },
  { tag: [tags.operator, tags.punctuation, tags.separator], color: '#b8a58a' },
  { tag: [tags.bracket, tags.paren, tags.squareBracket, tags.brace], color: '#ccb592' },
  { tag: tags.invalid, color: '#ff8a7d', textDecoration: 'underline wavy #e05344' },
])

const sandGoldEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#110e0b',
      color: '#ebd9be',
      height: '100%',
      fontSize: '12.5px',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    },
    '&.cm-focused': {
      outline: 'none',
    },
    '.cm-scroller': {
      overflow: 'auto',
      fontFamily: 'inherit',
      lineHeight: '1.6',
      scrollbarColor: 'rgba(218, 182, 128, 0.28) #110e0b',
      scrollbarWidth: 'thin',
    },
    '.cm-content': {
      padding: '12px 0',
      caretColor: '#f0a435',
    },
    '.cm-line': {
      padding: '0 14px 0 10px',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#f0a435',
      borderLeftWidth: '2px',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(230, 168, 58, 0.26)',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(230, 168, 58, 0.065)',
    },
    '.cm-gutters': {
      backgroundColor: '#15110d',
      color: '#766756',
      borderRight: '1px solid rgba(218, 182, 128, 0.14)',
      minWidth: '42px',
      userSelect: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 10px 0 8px',
      fontSize: '11px',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(230, 168, 58, 0.11)',
      color: '#e6a83a',
      fontWeight: '600',
    },
    '.cm-error-line': {
      backgroundColor: 'rgba(224, 83, 68, 0.18)',
      boxShadow: 'inset 3px 0 0 #e05344',
    },
    '.cm-matchingBracket, .cm-nonmatchingBracket': {
      backgroundColor: 'rgba(230, 168, 58, 0.22)',
      outline: '1px solid rgba(240, 164, 53, 0.55)',
      borderRadius: '2px',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'rgba(143, 224, 163, 0.16)',
      borderRadius: '2px',
    },
    '.cm-placeholder': {
      color: '#7a6b59',
      fontStyle: 'italic',
    },
    '.cm-panels': {
      backgroundColor: '#1b1611',
      color: '#ebd9be',
      borderBottom: '1px solid rgba(218, 182, 128, 0.22)',
    },
    '.cm-search': {
      padding: '6px 10px',
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      fontSize: '11px',
    },
    '.cm-textfield': {
      backgroundColor: '#110e0b',
      color: '#f4ead8',
      border: '1px solid rgba(218, 182, 128, 0.3)',
      borderRadius: '4px',
      padding: '3px 7px',
      outline: 'none',
    },
    '.cm-textfield:focus': {
      borderColor: '#e6a83a',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: '#261f18',
      color: '#ebd9be',
      border: '1px solid rgba(218, 182, 128, 0.28)',
      borderRadius: '4px',
      padding: '3px 8px',
      cursor: 'pointer',
    },
    '.cm-button:hover': {
      borderColor: '#e6a83a',
      color: '#fff7e8',
    },
    '.cm-panel.cm-search [name=close]': {
      color: '#b4a48e',
      backgroundColor: 'transparent',
      border: 'none',
      cursor: 'pointer',
    },
  },
  { dark: true },
)

export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  placeholder,
  errorLine = null,
  jumpToLine = null,
  className,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const syncingExternalRef = useRef(false)

  const readOnlyCompartmentRef = useRef<Compartment>(new Compartment())
  const placeholderCompartmentRef = useRef<Compartment>(new Compartment())

  // Mount CodeMirror EditorView once and destroy cleanly on unmount.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const readOnlyComp = readOnlyCompartmentRef.current
    const placeholderComp = placeholderCompartmentRef.current

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        EditorState.tabSize.of(2),
        indentUnit.of('  '),
        javascript(),
        syntaxHighlighting(sandGoldHighlightStyle),
        sandGoldEditorTheme,
        errorLineField,
        keymap.of([indentWithTab, ...searchKeymap, ...defaultKeymap, ...historyKeymap]),
        readOnlyComp.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        placeholderComp.of(placeholder ? cmPlaceholder(placeholder) : []),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || syncingExternalRef.current) return
          const next = update.state.doc.toString()
          onChangeRef.current(next)
        }),
      ],
    })

    const view = new EditorView({ state, parent: host })
    viewRef.current = view

    if (errorLine) {
      view.dispatch({ effects: setErrorLineEffect.of(errorLine) })
    }

    return () => {
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Sync controlled `value` smoothly without disturbing cursor when already in sync.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return

    const prevHead = view.state.selection.main.head
    const nextHead = Math.min(prevHead, value.length)
    syncingExternalRef.current = true
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        selection: { anchor: nextHead },
      })
    } finally {
      syncingExternalRef.current = false
    }
  }, [value])

  // Sync `readOnly` dynamically.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
  }, [readOnly])

  // Sync `placeholder` dynamically.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: placeholderCompartmentRef.current.reconfigure(
        placeholder ? cmPlaceholder(placeholder) : [],
      ),
    })
  }, [placeholder])

  // Sync `errorLine` highlight decoration.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: setErrorLineEffect.of(errorLine ?? null),
    })
  }, [errorLine, value])

  // Jump to and center `jumpToLine` whenever seq changes.
  useEffect(() => {
    const view = viewRef.current
    if (!view || !jumpToLine) return
    const totalLines = view.state.doc.lines
    if (totalLines <= 0) return
    const clampedLine = Math.min(Math.max(1, Math.floor(jumpToLine.line)), totalLines)
    const lineInfo = view.state.doc.line(clampedLine)
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    })
    view.focus()
  }, [jumpToLine?.line, jumpToLine?.seq])

  return (
    <div
      ref={hostRef}
      className={className ? `cm-workbench-editor ${className}` : 'cm-workbench-editor'}
      style={{ height: '100%', width: '100%', overflow: 'hidden' }}
    />
  )
}
