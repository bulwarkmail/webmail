"use client";

import "./composer.css";
import React, { useEffect, useCallback, useLayoutEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useEditor, useEditorState, EditorContent, type Editor } from "@tiptap/react";
import type { SuggestionProps } from "@tiptap/suggestion";
import StarterKit from "@tiptap/starter-kit";
import Paragraph from "@tiptap/extension-paragraph";
import Heading, { type Level } from "@tiptap/extension-heading";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import TextAlign from "@tiptap/extension-text-align";
import { TextDirection } from "@/components/email/text-direction";
import { ImeComposition } from "@/components/email/ime-composition";
import { PlainTextPaste } from "@/components/email/plain-text-paste";
import { handlePlainPasteKey } from "@/components/email/paste-plain-shortcut";
import { pastedImageFiles } from "@/components/email/paste-images";
import { TextStyle, BackgroundColor } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import { FontFamily } from "@/components/email/font-family";
import { FontSize, FONT_SIZES, composeTextStyleCss, type ComposeTextStyle } from "@/components/email/font-size";
import { COMPOSE_FONTS, composeFontFor } from "@/lib/compose-fonts";
import { ResizableImage } from "@/components/email/resizable-image";
import Placeholder from "@tiptap/extension-placeholder";
import {
  StyledTable,
  StyledTableRow,
  StyledTableHeader,
  StyledTableCell,
  TablePaste,
} from "@/components/email/table-paste";
import { selectedRect } from "@tiptap/pm/tables";
import { NodeSelection } from "@tiptap/pm/state";
import { useMediaQuery } from "@/hooks/use-media-query";
import { ReplyQuoteCollapse } from "@/components/email/reply-quote-collapse";
import { QuotedHtml, restoreCaretAfterContentSync, serializeEditorContent } from "@/components/email/quoted-html";
import { boundNesting } from "@/lib/html-nesting";
import { keepLoadedParagraphSpacing, paragraphStyleWithoutSpacing, trailingParagraphBreakRule } from "@/components/email/paragraph-breaks";
import { SignatureBlock } from "@/components/email/signature-block";
import { LinkedFiles } from "@/components/email/linked-files-node";
import { useFileBlockWords } from "@/components/email/use-file-block-words";
import { styledBlockAttributes } from "@/components/email/styled-block-attributes";
import { StyledLists } from "@/components/email/styled-lists";
import { RecipientMention, RecipientMentionList, type RecipientMentionListHandle } from "@/components/email/recipient-mention";
import { MentionChipCard, setMentionRecipients } from "@/components/email/mention-chip";
import { mentionSuggestions, type MentionCandidate, type MentionContact } from "@/lib/recipient-mentions";
import { cn } from "@/lib/cn";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { getMarkRange, textblockTypeInputRule } from "@tiptap/core";
import { LinkDialog, withLinkScheme } from "@/components/email/link-dialog";
import { ImageUrlDialog } from "@/components/email/image-url-dialog";
import { ImageAltDialog } from "@/components/email/image-alt-dialog";
import { captureVisibleAnchorRect, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { useFormatPainter } from "@/components/email/use-format-painter";
import {
  FOLDABLE_GROUPS,
  measureFormattingToolbar,
  TABLE_PICKER_COLS,
  TableSizePicker,
  TEXT_COLORS,
  TEXT_COLOR_NAMES,
  ToolbarButton,
  ToolbarPopover,
  ToolbarSeparator,
  type FoldableGroup,
} from "@/components/email/rich-text-toolbar";

export { withLinkScheme };
import { useSettingsStore } from "@/stores/settings-store";
import { createTextCheckExtension, type TextCheckOptions } from "@/components/email/proofreading/text-check-extension";
import { useTranslations } from "next-intl";
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Strikethrough,
  List,
  ListOrdered,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Link as LinkIcon,
  Undo,
  Redo,
  Quote,
  Code,
  RemoveFormatting,
  FormatPainter,
  Heading1,
  Heading2,
  Table as TableIcon,
  Baseline,
  Typeface,
  Highlighter,
  Rows3,
  ChevronRight,
  ImageIcon,
  TextDirectionRtl, RowInsertTop, RowInsertBottom, ColumnInsertLeft, ColumnInsertRight, RowRemove, ColumnRemove, TableOff, MoreVertical,
} from "@/components/icons";

/** A button added to the formatting toolbar from outside (a plugin's). */
export interface ToolbarExtraAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

export interface InlineImageUpload {
  src: string;
  cid?: string;
}

const StyledParagraph = Paragraph.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...styledBlockAttributes,
      style: { ...styledBlockAttributes.style, parseHTML: paragraphStyleWithoutSpacing },
    };
  },
  // The <br> serializeEditorContent adds to empty lines isn't a hard break.
  parseHTML() {
    return [...(this.parent?.() ?? []), trailingParagraphBreakRule];
  },
});

// The levels the toolbar, its shortcuts and Markdown typing create.
const COMPOSED_HEADING_LEVELS: Level[] = [1, 2];

// Every level parses, so a draft or pasted text with an <h3> keeps it and its
// style instead of turning into a paragraph. Typing still makes only the levels
// the toolbar offers.
const StyledHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...styledBlockAttributes,
    };
  },
  addKeyboardShortcuts() {
    return Object.fromEntries(COMPOSED_HEADING_LEVELS.map((level) => [
      `Mod-Alt-${level}`,
      () => this.editor.commands.toggleHeading({ level }),
    ]));
  },
  addInputRules() {
    return COMPOSED_HEADING_LEVELS.map((level) => textblockTypeInputRule({
      find: new RegExp(`^(#{1,${level}})\\s$`),
      type: this.type,
      getAttributes: { level },
    }));
  },
});

interface RichTextEditorProps {
  content: string;
  onChange: (html: string) => void;
  onImageUpload?: (file: File) => Promise<InlineImageUpload | null>;
  placeholder?: string;
  className?: string;
  hasError?: boolean;
  onEditorReady?: (editor: Editor) => void;
  /** Recipients an "@" in the text offers to mention; none turns it off. */
  mentionCandidates?: MentionCandidate[];
  /**
   * Contacts matching what was typed after the "@", offered after the
   * recipients. Without it, an "@" offers the recipients only.
   */
  findMentionContacts?: (query: string) => MentionContact[];
  /** The field a picked contact who isn't a recipient yet is added to. */
  mentionAddsTo?: 'to' | 'cc';
  /** A contact was picked who isn't a recipient yet. */
  onMentionAdd?: (candidate: MentionCandidate) => void;
  /**
   * A small bar over selected text (bold, italic, underline, the lists, link)
   * while the toolbar is folded away. Only with a mouse: a touch selection
   * brings up the system's own menu there.
   */
  selectionToolbar?: boolean;
  /**
   * Alt+F10 with the toolbar folded away: the toolbar is asked for, and the
   * focus moves into it once it shows.
   */
  onShowToolbar?: () => void;
  /**
   * Where the formatting toolbar sits: above the text (the default), pinned
   * to the bottom of the editor as Gmail's compose window has it, or folded
   * away entirely.
   */
  toolbarPlacement?: 'top' | 'bottom' | 'hidden';
  /**
   * "short" keeps bold, italic, underline, the lists and link: enough for a
   * few lines such as an out-of-office reply. "full" is the composer's.
   */
  toolbar?: 'full' | 'short';
  /**
   * A "Picture" button that takes a picture's web address (a signature's logo). Pictures
   * pasted or dropped still need onImageUpload.
   */
  pictureFromWeb?: boolean;
  /** The editing area's accessible name ("Message"). */
  ariaLabel?: string;
  /** The body failed validation: exposed as aria-invalid on the editing area. */
  ariaInvalid?: boolean;
  /** The id of the text that explains the error. */
  ariaDescribedBy?: string;
  /** The font and size the text starts in (the sent mail carries them too). */
  defaultTextStyle?: ComposeTextStyle;
  /**
   * The browser's own spell check. Off while a proofreading plugin checks
   * spelling here, so there aren't two sets of underlines.
   */
  spellcheck?: boolean;
  /** The language the text is written in (the writing-language setting). */
  lang?: string;
  /** Proofreading underlines: clicks on them, and keys in the text. */
  textCheck?: TextCheckOptions;
  /**
   * Buttons after the toolbar's own, drawn like them (the composer's
   * composer-format-actions). Where the row is short they go behind More
   * first, before any of the toolbar's own groups. A click keeps the text's
   * selection.
   */
  extraActions?: ToolbarExtraAction[];
}

/** What the editing area tells assistive technology, besides TipTap's role=textbox. */
export function editorA11yAttributes({ ariaLabel, ariaInvalid, ariaDescribedBy, defaultTextStyle, spellcheck = true, lang }: Pick<RichTextEditorProps, 'ariaLabel' | 'ariaInvalid' | 'ariaDescribedBy' | 'defaultTextStyle' | 'spellcheck' | 'lang'>): Record<string, string> {
  const style = defaultTextStyle ? composeTextStyleCss(defaultTextStyle) : "";
  return {
    class: "tiptap focus-inset min-h-[100px] px-4 py-3 text-sm text-foreground",
    ...(style ? { style } : {}),
    role: "textbox",
    "aria-multiline": "true",
    spellcheck: spellcheck ? "true" : "false",
    ...(lang ? { lang } : {}),
    ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
    ...(ariaInvalid ? { "aria-invalid": "true" } : {}),
    ...(ariaInvalid && ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
  };
}

const NO_EXTRA_ACTIONS: ToolbarExtraAction[] = [];
/** Before the toolbar is measured: nothing folded, every plugin button in the row. */
const NO_FOLD = { groups: 0, extras: Number.POSITIVE_INFINITY };

type AltRequest = { pos: number };

/** The image an alt-text request is about; null once it is gone. */
function findAltTarget(editor: Editor, request: AltRequest | undefined): { pos: number; alt: string | null; src: string } | null {
  if (!request) return null;
  const node = editor.state.doc.nodeAt(request.pos);
  return node?.type.name === "image" ? { pos: request.pos, alt: node.attrs.alt, src: node.attrs.src } : null;
}

/**
 * The bar over selected text while the toolbar is folded away: bold, italic,
 * underline, the two lists and link. It shows once the selection is made
 * (the pointer up, or a selection by keyboard), above the text or below it
 * where there is no room, and goes with the selection or the focus. Only
 * with a mouse: a touch selection brings up the system's own menu, which it
 * would cover. The buttons keep the text's focus and selection, so they are
 * not Tab stops; the keyboard has the shortcuts and Alt+F10.
 */
function SelectionFormatBar({ editor, onLink }: { editor: Editor; onLink: () => void }) {
  const tToolbar = useTranslations("email_composer.toolbar");
  const tComposer = useTranslations("email_composer");
  const mouse = useMediaQuery("(hover: hover) and (pointer: fine)");
  const barRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  // Bumped on every selection change and scroll: the position is worked out again.
  const [tick, setTick] = useState(0);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!mouse) {
      setShown(false);
      return;
    }
    const dom = editor.view.dom;
    let pressed = false;
    let frame = 0;
    const update = () => {
      const { selection } = editor.state;
      setShown(!pressed && editor.isEditable && editor.isFocused && !selection.empty && !(selection instanceof NodeSelection));
      setTick((n) => n + 1);
    };
    const onPointerDown = () => { pressed = true; setShown(false); };
    const onPointerUp = () => {
      if (!pressed) return;
      pressed = false;
      // After ProseMirror has read the finished selection.
      frame = requestAnimationFrame(update);
    };
    const onBlur = () => setShown(false);
    const onMove = () => setTick((n) => n + 1);
    editor.on("selectionUpdate", update);
    editor.on("focus", update);
    editor.on("blur", onBlur);
    dom.addEventListener("pointerdown", onPointerDown);
    dom.ownerDocument.addEventListener("pointerup", onPointerUp);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("focus", update);
      editor.off("blur", onBlur);
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.ownerDocument.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      cancelAnimationFrame(frame);
    };
  }, [editor, mouse]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!shown || !bar || editor.isDestroyed) {
      setPlace(null);
      return;
    }
    const { from, to } = editor.state.selection;
    let start: { top: number; bottom: number; left: number };
    let end: { top: number; bottom: number; right: number };
    try {
      start = editor.view.coordsAtPos(from);
      end = editor.view.coordsAtPos(to);
    } catch {
      setPlace(null);
      return;
    }
    const gap = 8;
    const width = bar.offsetWidth;
    const height = bar.offsetHeight;
    const view = bar.ownerDocument.documentElement;
    // Centred over the selection's first line, or under its last where the top has no room.
    const sameLine = Math.abs(start.top - end.top) < 4;
    const middle = sameLine ? (start.left + end.right) / 2 : start.left + width / 2;
    const left = Math.min(Math.max(gap, middle - width / 2), view.clientWidth - width - gap);
    // Inside the text area: over the fields or the tools above it, it would hide them.
    const textTop = Math.max(0, editor.view.dom.getBoundingClientRect().top);
    const above = start.top - height - gap;
    const top = above >= textTop ? above : end.bottom + gap;
    setPlace((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
  }, [shown, tick, editor]);

  if (!shown) return null;
  const keep = (event: React.MouseEvent) => event.preventDefault();
  const button = (item: string, label: string, pressed: boolean | undefined, run: () => void, icon: React.ReactNode) => (
    <button
      type="button"
      tabIndex={-1}
      data-selection-format={item}
      onMouseDown={keep}
      onClick={run}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      className={cn("grid h-8 w-8 place-items-center rounded hover:bg-accent", pressed && "bg-accent text-accent-foreground")}
    >
      {icon}
    </button>
  );
  return createPortal(
    <div
      ref={barRef}
      role="toolbar"
      aria-label={tComposer("formatting")}
      data-selection-format-bar=""
      className="fixed z-[55] flex items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 text-popover-foreground shadow-md"
      style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, visibility: "hidden" }}
    >
      {button("bold", tToolbar("bold"), editor.isActive("bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="w-4 h-4" />)}
      {button("italic", tToolbar("italic"), editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="w-4 h-4" />)}
      {button("underline", tToolbar("underline"), editor.isActive("underline"), () => editor.chain().focus().toggleUnderline().run(), <UnderlineIcon className="w-4 h-4" />)}
      <ToolbarSeparator />
      {button("bullet-list", tToolbar("bullet_list"), editor.isActive("bulletList"), () => editor.chain().focus().toggleBulletList().run(), <List className="w-4 h-4" />)}
      {button("ordered-list", tToolbar("ordered_list"), editor.isActive("orderedList"), () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered className="w-4 h-4" />)}
      <ToolbarSeparator />
      {button("link", tToolbar("link"), editor.isActive("link"), onLink, <LinkIcon className="w-4 h-4" />)}
    </div>,
    editor.view.dom.ownerDocument.body,
  );
}

// Outputs the parent has not handed back yet. A parent that never does (it
// ignores onChange) must not make the list grow with every keystroke.
const MAX_UNECHOED_OUTPUTS = 20;

export function RichTextEditor({
  content,
  onChange,
  onImageUpload,
  pictureFromWeb = false,
  placeholder,
  className,
  hasError,
  onEditorReady,
  mentionCandidates,
  findMentionContacts,
  mentionAddsTo = 'to',
  onMentionAdd,
  selectionToolbar = false,
  onShowToolbar,
  toolbarPlacement = 'top',
  toolbar = 'full',
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  defaultTextStyle,
  spellcheck = true,
  lang,
  textCheck: textCheckHandlers,
  extraActions = NO_EXTRA_ACTIONS,
}: RichTextEditorProps) {
  const rtlEditingSupport = useSettingsStore((st) => st.rtlEditingSupport);
  // Read once when the editor is built: a reply opens with the quote as set.
  const replyQuoteExpanded = useSettingsStore((st) => st.replyQuoteDisplay === 'expanded');
  const tComposer = useTranslations("email_composer");
  const fileBlockWords = useFileBlockWords();
  const tUx = useTranslations("compose_ux");
  const tQuote = useTranslations("email_viewer");
  const onImageUploadRef = React.useRef(onImageUpload);
  onImageUploadRef.current = onImageUpload;
  const onEditorReadyRef = React.useRef(onEditorReady);
  onEditorReadyRef.current = onEditorReady;
  const textCheckRef = React.useRef(textCheckHandlers);
  textCheckRef.current = textCheckHandlers;
  // Built once with the editor; reads the latest handlers.
  const [textCheck] = useState(() => createTextCheckExtension(() => ({
    onOpen: (key, anchor, via) => textCheckRef.current?.onOpen(key, anchor, via),
    onKey: (event) => textCheckRef.current?.onKey?.(event) ?? false,
  })));
  const mentionCandidatesRef = React.useRef<MentionCandidate[]>([]);
  mentionCandidatesRef.current = mentionCandidates ?? [];
  // Read on every keystroke after an "@"; the editor is built only once.
  const mentionContactsRef = React.useRef({ findMentionContacts, mentionAddsTo, onMentionAdd });
  mentionContactsRef.current = { findMentionContacts, mentionAddsTo, onMentionAdd };
  const [mention, setMention] = useState<SuggestionProps<MentionCandidate, MentionCandidate> | null>(null);
  const mentionListRef = useRef<RecipientMentionListHandle>(null);
  // Alt+F10 in the text moves to the toolbar, as in other editors.
  const focusToolbarRef = useRef<(() => boolean) | null>(null);
  // A folded toolbar is asked for first; the focus follows once it shows.
  const onShowToolbarRef = useRef(onShowToolbar);
  onShowToolbarRef.current = onShowToolbar;
  const focusToolbarOnShowRef = useRef(false);
  // Images waiting for a description, one dialog at a time.
  const [altQueue, setAltQueue] = useState<AltRequest[]>([]);
  // Insert link, for the key handler set up with the editor.
  const addLinkRef = useRef<(() => void) | null>(null);
  // What the editor reported through onChange, oldest first, until the parent
  // hands it back as `content`.
  const unechoedOutputsRef = useRef<string[]>([]);
  // The editor parses what it starts with itself.
  const [firstContent] = useState(() => boundNesting(content));

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        paragraph: false,
        link: false,
        underline: false,
      }),
      StyledParagraph,
      StyledHeading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
      StyledLists,
      Underline,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { rel: "noopener noreferrer nofollow" },
      }),
      TextAlign.configure({
        types: ["heading", "paragraph"],
      }),
      TextStyle,
      Color,
      BackgroundColor,
      FontSize,
      FontFamily,
      ResizableImage.configure({
        onEditAlt: (pos: number) => setAltQueue((queue) => [...queue, { pos }]),
        editAltLabel: tComposer("image_alt.edit"),
        addAltLabel: tUx("add_description"),
      }),
      Placeholder.configure({
        placeholder,
      }),
      StyledTable.configure({
        resizable: true,
        HTMLAttributes: {
          border: "1",
          cellpadding: "6",
          cellspacing: "0",
          width: "100%",
          style: "width:100%;border-collapse:collapse;",
        },
      }),
      StyledTableRow,
      StyledTableHeader.configure({
        HTMLAttributes: {
          style: "padding:6px 8px;border:1px solid #ccc;background-color:#f5f5f5;color:#1f2937;text-align:left;",
        },
      }),
      StyledTableCell.configure({
        HTMLAttributes: {
          style: "padding:6px 8px;border:1px solid #ccc;vertical-align:top;",
        },
      }),
      // Quoted/forwarded original email body - held verbatim as an atomic
      // node so layout-heavy HTML survives 1:1 (see quoted-html.ts).
      QuotedHtml,
      ReplyQuoteCollapse.configure({ show: tQuote("show_quoted_text"), hide: tQuote("hide_quoted_text"), expanded: replyQuoteExpanded }),
      // Identity signature - held verbatim as a non-editable atomic node so
      // rich/branded signatures keep their inline styling in the editor and
      // in the sent mail (see signature-block.ts). Double-click unlocks it
      // into editable content (#822).
      SignatureBlock.configure({ editHint: tComposer('signature_edit_hint') }),
      LinkedFiles.configure({ words: fileBlockWords, removeLabel: (name: string) => `${tComposer('recipient_remove')} ${name}` }),
      TextDirection,
      ImeComposition,
      PlainTextPaste,
      TablePaste,
      // "@" offers the recipients and inserts a first name (see
      // recipient-mention.tsx). The editor is built once, so the candidates
      // and the list are reached through refs and a stable state setter.
      RecipientMention.configure({
        getCandidates: (query) => {
          const recipients = mentionCandidatesRef.current;
          const { findMentionContacts: find, mentionAddsTo: addsTo } = mentionContactsRef.current;
          return mentionSuggestions(recipients, query && find ? find(query) : [], query, addsTo);
        },
        onPick: (candidate) => {
          if (candidate.addsTo) mentionContactsRef.current.onMentionAdd?.(candidate);
        },
        render: () => ({
          onStart: (props) => setMention(props),
          // Every keystroke first reports a pending lookup with no items;
          // keeping the last list until the new one is in avoids a flicker.
          onUpdate: (props) => {
            if (!props.loading) setMention(props);
          },
          onKeyDown: ({ event }) => mentionListRef.current?.onKeyDown(event) ?? false,
          onExit: () => setMention(null),
        }),
      }),
      textCheck,
    ],
    // One newline per paragraph when copying out as plain text, the inverse
    // of PlainTextPaste: a blank line is an empty paragraph, so the default
    // "\n\n" separator doubled every line break.
    coreExtensionOptions: {
      clipboardTextSerializer: { blockSeparator: "\n" },
    },
    // Tiptap's own textDirection (one direction for the whole editor) has
    // the name of ours, which sets it per block: two of a name made tiptap
    // warn on every composer open.
    enableCoreExtensions: { textDirection: false },
    content: firstContent,
    editorProps: {
      attributes: editorA11yAttributes({ ariaLabel, ariaInvalid, ariaDescribedBy, defaultTextStyle, spellcheck, lang }),
      handleKeyDown: (view, event) => {
        if (handlePlainPasteKey(view, event)) return true;
        if (event.altKey && event.key === "F10") {
          if (focusToolbarRef.current?.()) {
            event.preventDefault();
            return true;
          }
          if (onShowToolbarRef.current) {
            focusToolbarOnShowRef.current = true;
            onShowToolbarRef.current();
            event.preventDefault();
            return true;
          }
        }
        // Ctrl+K inserts a link, as in Gmail, Outlook and Word.
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k" && addLinkRef.current) {
          event.preventDefault();
          addLinkRef.current();
          return true;
        }
        return false;
      },
      handleDrop: (view, event) => {
        if (!event.dataTransfer?.files?.length) return false;
        const upload = onImageUploadRef.current;
        const imageFiles = upload
          ? Array.from(event.dataTransfer.files).filter(f => f.type.startsWith("image/"))
          : [];
        // A file dragged from the desktop also carries its path as text
        // (file:///...), which ProseMirror would insert. Claim the drop but
        // let it bubble so the composer attaches the file.
        if (!upload || imageFiles.length === 0) return true;
        event.preventDefault();
        event.stopPropagation();
        for (const file of imageFiles) {
          upload(file).then((result) => {
            if (result) {
              const { state } = view;
              const pos = view.posAtCoords({ left: event.clientX, top: event.clientY });
              // No alt yet (never the file name).
              const node = state.schema.nodes.image.create({ src: result.src, alt: null, cid: result.cid });
              const tr = state.tr.insert(pos?.pos ?? state.selection.anchor, node);
              view.dispatch(tr);
              // No dialog: the image offers "Add description" itself.
            }
          });
        }
        return true;
      },
      handlePaste: (view, event) => {
        const upload = onImageUploadRef.current;
        if (!upload) return false;
        const imageFiles = pastedImageFiles(event.clipboardData);
        if (imageFiles.length === 0) return false;
        event.preventDefault();
        for (const file of imageFiles) {
          upload(file).then((result) => {
            if (result) {
              const { state } = view;
              const node = state.schema.nodes.image.create({ src: result.src, alt: null, cid: result.cid });
              const tr = state.tr.replaceSelectionWith(node);
              view.dispatch(tr);
              // No dialog: the image offers "Add description" itself.
            }
          });
        }
        return true;
      },
    },
    onUpdate: ({ editor }) => {
      // serializeEditorContent (not getHTML) so the verbatim quoted-original
      // HTML held in the QuotedHtml atom node is emitted intact.
      const html: string = serializeEditorContent(editor);
      const unechoed: string[] = unechoedOutputsRef.current;
      unechoed.push(html);
      if (unechoed.length > MAX_UNECHOED_OUTPUTS) unechoed.shift();
      onChange(html);
    },
    immediatelyRender: false,
  });

  // Sync external content changes (e.g. template application). Compare against
  // the custom serialization so a doc that only differs inside a QuotedHtml
  // island isn't needlessly re-parsed (which would reset the island DOM).
  // What comes in keeps the paragraph spacing it was written with, so a draft
  // from another client is shown and sent the way it was meant (#1416).
  // The editor's own output coming back is not a change from outside. React
  // may run this effect only after the editor has moved on (in Safari typing
  // arrives outside any event, so it renders at default priority and runs
  // effects in a later task): putting that output back would undo the keys
  // typed since and drop the caret into the next line.
  useEffect(() => {
    if (!editor) return;
    const unechoed: string[] = unechoedOutputsRef.current;
    const echoed: number = unechoed.indexOf(content);
    if (echoed !== -1) {
      unechoed.splice(0, echoed + 1);
      return;
    }
    unechoed.length = 0;
    const loaded = keepLoadedParagraphSpacing(content);
    if (loaded !== serializeEditorContent(editor)) {
      const caret = editor.state.selection.from;
      editor.commands.setContent(loaded, { emitUpdate: false });
      restoreCaretAfterContentSync(editor, caret);
    }
  }, [content, editor]);

  // The name and error state change after the editor is built (a failed
  // send marks the body invalid): hand them to the editing area.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        attributes: editorA11yAttributes({ ariaLabel, ariaInvalid, ariaDescribedBy, defaultTextStyle, spellcheck, lang }),
      },
    });
  }, [editor, ariaLabel, ariaInvalid, ariaDescribedBy, defaultTextStyle, spellcheck, lang]);

  // Re-render the toolbar when what it shows changes, also on a caret move
  // or an image selection that changes no text (the parent re-renders only
  // on text changes), so aria-pressed and the image button stay true.
  useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (!ed) return "";
      const style = ed.getAttributes("textStyle");
      return [
        "bold", "italic", "underline", "strike", "bulletList", "orderedList", "blockquote", "codeBlock", "link", "table", "image",
      ].map((name) => ed.isActive(name)).concat(
        ed.isActive("heading", { level: 1 }), ed.isActive("heading", { level: 2 }),
        ed.isActive({ textAlign: "left" }), ed.isActive({ textAlign: "center" }), ed.isActive({ textAlign: "right" }),
      ).join() + `|${style.fontSize ?? ""}|${style.fontFamily ?? ""}|${style.color ?? ""}|${style.backgroundColor ?? ""}|${ed.getAttributes("paragraph").dir ?? ""}|${ed.getAttributes("heading").dir ?? ""}`;
    },
  });

  // A request whose image is gone (deleted meanwhile) gives way to the next.
  useEffect(() => {
    if (editor && altQueue.length > 0 && !findAltTarget(editor, altQueue[0])) setAltQueue((queue) => queue.slice(1));
  }, [editor, altQueue]);

  // Expose the editor instance once it's ready so parents can target
  // specific nodes (e.g. swap the embedded signature on identity change).
  useEffect(() => {
    if (editor) onEditorReadyRef.current?.(editor);
  }, [editor]);

  // Mention chips of anyone not in To or Cc are marked, so a mention
  // doesn't quietly name someone who never gets the message.
  useEffect(() => {
    if (editor) setMentionRecipients(editor, mentionCandidates ? mentionCandidates.map((c) => c.email) : null);
  }, [editor, mentionCandidates]);

  // Insert link asks for the text and the address in the app's own dialog
  // (compose-p2-7); on a link it starts from the link's text and address and
  // offers "Remove link". The range is kept from when the dialog opened: the
  // dialog takes the focus, and with it the editor's selection.
  const [linkDialog, setLinkDialog] = useState<{ href: string; text: string; from: number; to: number; anchorRect: PopoverAnchorRect | null } | null>(null);
  const [pictureDialog, setPictureDialog] = useState(false);
  const [pictureAnchor, setPictureAnchor] = useState<PopoverAnchorRect | null>(null);
  const pictureButtonRef = useRef<HTMLElement | null>(null);
  const linkButtonRef = useRef<HTMLElement | null>(null);
  const tPicture = useTranslations("ux_p3_settings.picture");
  const addLink = useCallback(() => {
    if (!editor) return;
    const previousUrl = editor.getAttributes("link").href as string | undefined;
    let { from, to } = editor.state.selection;
    // The caret in a link edits the whole link.
    const linkType = editor.schema.marks.link;
    if (previousUrl && from === to && linkType) {
      const range = getMarkRange(editor.state.doc.resolve(from), linkType);
      if (range) ({ from, to } = range);
    }
    const text = editor.state.doc.textBetween(from, to, " ");
    let anchorRect: PopoverAnchorRect | null = null;
    try {
      const start = editor.view.coordsAtPos(from);
      const end = from === to ? start : editor.view.coordsAtPos(to);
      const left = Math.min(start.left, end.left);
      const right = Math.max(start.right, end.right);
      const top = Math.min(start.top, end.top);
      const bottom = Math.max(start.bottom, end.bottom);
      if (bottom > top || right > left) {
        anchorRect = {
          top,
          bottom,
          left,
          right,
          width: Math.max(1, right - left),
          height: Math.max(1, bottom - top),
        };
      }
    } catch {
      // Fall back to toolbar button below.
    }
    const linkBtn = toolbarRef.current?.querySelector<HTMLElement>('[data-toolbar-item="link"]') ?? null;
    linkButtonRef.current = linkBtn;
    if (!anchorRect) anchorRect = captureVisibleAnchorRect(linkBtn);
    setLinkDialog({ href: previousUrl ?? "", text, from, to, anchorRect });
  }, [editor]);
  addLinkRef.current = addLink;
  const applyLink = useCallback(({ text, href }: { text: string; href: string }) => {
    if (!editor || !linkDialog) return;
    const label = text.trim() ? text : href;
    const { from, to } = linkDialog;
    const chain = editor.chain().focus();
    if (from === to || label !== linkDialog.text) {
      // Nothing selected, or the text changed: the text goes in as the link.
      chain
        .insertContentAt({ from, to }, { type: "text", text: label, marks: [{ type: "link", attrs: { href } }] })
        .setTextSelection(from + label.length)
        .unsetMark("link")
        .run();
      return;
    }
    chain
      .setTextSelection({ from, to })
      .extendMarkRange("link")
      .setLink({ href })
      .run();
  }, [editor, linkDialog]);
  const removeLink = useCallback(() => {
    if (!editor || !linkDialog) return;
    editor
      .chain()
      .focus()
      .setTextSelection({ from: linkDialog.from, to: linkDialog.to })
      .extendMarkRange("link")
      .unsetLink()
      .run();
  }, [editor, linkDialog]);

  const tToolbar = useTranslations("email_composer.toolbar");
  const tWindows = useTranslations("compose_windows");
  const [tableMenuOpen, setTableMenuOpen] = useState(false);
  const tableWrapperRef = useRef<HTMLDivElement>(null);
  // Nested inside the table menu: the cell-background palette lives in its
  // own submenu rather than flat in the menu.
  const [cellBgMenuOpen, setCellBgMenuOpen] = useState(false);
  const cellBgButtonRef = useRef<HTMLButtonElement>(null);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const colorWrapperRef = useRef<HTMLDivElement>(null);
  const [bgColorMenuOpen, setBgColorMenuOpen] = useState(false);
  const bgColorWrapperRef = useRef<HTMLDivElement>(null);
  const [fontSizeMenuOpen, setFontSizeMenuOpen] = useState(false);
  const fontSizeWrapperRef = useRef<HTMLDivElement>(null);
  const fontSizeButtonRef = useRef<HTMLButtonElement>(null);
  const tFont = useTranslations("settings.accessibility");
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const fontWrapperRef = useRef<HTMLDivElement>(null);
  const fontButtonRef = useRef<HTMLButtonElement>(null);
  const colorButtonRef = useRef<HTMLButtonElement>(null);
  const bgColorButtonRef = useRef<HTMLButtonElement>(null);
  const tableButtonRef = useRef<HTMLButtonElement>(null);

  const { painter, armPainter } = useFormatPainter(editor);

  // The toolbar is one Tab stop (roving tabindex): the button that had the
  // focus last keeps it, the arrows, Home and End move inside.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const rovingItemRef = useRef<string | null>(null);
  // Buttons in the "More formatting" panel are the panel's, with its own keys.
  const inRow = (el: HTMLElement) => !el.closest("[data-toolbar-more-panel]");
  const toolbarItems = () =>
    Array.from(toolbarRef.current?.querySelectorAll<HTMLButtonElement>("[data-toolbar-item]") ?? [])
      .filter((el) => !el.disabled && inRow(el));
  const syncToolbarTabStops = (focus?: HTMLButtonElement) => {
    const all = Array.from(toolbarRef.current?.querySelectorAll<HTMLButtonElement>("[data-toolbar-item]") ?? []).filter(inRow);
    const enabled = all.filter((el) => !el.disabled);
    const current = focus ?? enabled.find((el) => el.dataset.toolbarItem === rovingItemRef.current) ?? enabled[0];
    if (current) rovingItemRef.current = current.dataset.toolbarItem ?? null;
    for (const el of all) el.tabIndex = el === current ? 0 : -1;
  };
  // After every render: buttons come and go (RTL, undo turning disabled).
  useLayoutEffect(() => {
    syncToolbarTabStops();
    // Alt+F10 asked for the folded toolbar: into it, now that it shows.
    if (focusToolbarOnShowRef.current && toolbarPlacement !== 'hidden') {
      focusToolbarOnShowRef.current = false;
      focusToolbarRef.current?.();
    }
  });
  focusToolbarRef.current = () => {
    const toolbar = toolbarRef.current;
    if (!toolbar || toolbarPlacement === 'hidden' || getComputedStyle(toolbar).display === "none") return false;
    syncToolbarTabStops();
    const stop = toolbar.querySelector<HTMLButtonElement>('[data-toolbar-item][tabindex="0"]');
    stop?.focus();
    return !!stop && document.activeElement === stop;
  };

  // One row: what doesn't fit goes behind "More formatting" (a wrapped
  // second row took the body's room in a narrow composer).
  const [fold, setFold] = useState<{ groups: number; extras: number }>(NO_FOLD);
  const foldCount = fold.groups;
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreWrapperRef = useRef<HTMLDivElement>(null);
  const hasEditor = !!editor;
  const extraCount = extraActions.length;
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const measure = () => setFold((prev) => {
      const next = measureFormattingToolbar(toolbar, !!rtlEditingSupport, extraCount);
      return prev.groups === next.groups && prev.extras === next.extras ? prev : next;
    });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measure();
      setMoreOpen(false);
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [hasEditor, rtlEditingSupport, extraCount]);

  useOutsidePress(moreOpen, [moreWrapperRef], () => setMoreOpen(false));
  useOutsidePress(fontSizeMenuOpen, [fontSizeWrapperRef], () => setFontSizeMenuOpen(false));
  useOutsidePress(fontMenuOpen, [fontWrapperRef], () => setFontMenuOpen(false));
  useOutsidePress(colorMenuOpen, [colorWrapperRef], () => setColorMenuOpen(false));
  useOutsidePress(bgColorMenuOpen, [bgColorWrapperRef], () => setBgColorMenuOpen(false));
  useOutsidePress(tableMenuOpen, [tableWrapperRef], () => setTableMenuOpen(false));

  // The submenu's open state only makes sense while its parent menu is.
  useEffect(() => {
    if (!tableMenuOpen) setCellBgMenuOpen(false);
  }, [tableMenuOpen]);

  if (!editor) {
    return (
      <div className={cn("min-h-[100px]", className)} />
    );
  }

  const currentFontSize: string | null = editor.getAttributes("textStyle").fontSize ?? null;
  const currentFont = composeFontFor(editor.getAttributes("textStyle").fontFamily);
  const currentColor: string | null = editor.getAttributes("textStyle").color ?? null;
  const currentBgColor: string | null = editor.getAttributes("textStyle").backgroundColor ?? null;

  // The image the alt dialog is about, and where it is now.
  const altRequest = altQueue[0];
  const altTarget = findAltTarget(editor, altRequest);
  const imageSelected = editor.isActive("image");

  // A group that doesn't fit renders in the "More formatting" panel instead, in row order.
  const folded = new Set<FoldableGroup>(FOLDABLE_GROUPS.slice(0, foldCount).map((group) => group.id));
  const overflow: React.ReactNode[] = [];
  const short = toolbar === 'short';
  const place = (group: FoldableGroup, node: React.ReactNode) => {
    if (short) return null;
    if (!folded.has(group)) return node;
    overflow.push(<React.Fragment key={group}>{node}</React.Fragment>);
    return null;
  };

  const underlineButton = (
    <ToolbarButton
      item="underline"
      pressed={editor.isActive("underline")}
      onClick={() => editor.chain().focus().toggleUnderline().run()}
      title={tToolbar("underline")}
    >
      <UnderlineIcon className="w-4 h-4" />
    </ToolbarButton>
  );

  const onToolbarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // Keys inside a popover are the popover's.
    if (!target.hasAttribute("data-toolbar-item")) return;
    const items = toolbarItems();
    const i = items.indexOf(target as HTMLButtonElement);
    if (i < 0) return;
    const rtl = toolbarRef.current ? getComputedStyle(toolbarRef.current).direction === "rtl" : false;
    let next: number;
    if (e.key === (rtl ? "ArrowLeft" : "ArrowRight")) next = (i + 1) % items.length;
    else if (e.key === (rtl ? "ArrowRight" : "ArrowLeft")) next = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else return;
    e.preventDefault();
    syncToolbarTabStops(items[next]);
    items[next].focus();
  };
  const onToolbarFocus = (e: React.FocusEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target instanceof HTMLButtonElement && target.hasAttribute("data-toolbar-item") && inRow(target)) syncToolbarTabStops(target);
  };

  // The background colour of the first selected cell (the caret's cell
  // for a text selection), for the table menu's cell-background palette.
  const currentCellBackground = () => {
    if (!editor.isActive("table")) return null;
    try {
      const rect = selectedRect(editor.state);
      const pos = rect.map.cellsInRect(rect)[0];
      const cell = editor.state.doc.nodeAt(rect.tableStart + pos);
      const match = /background-color\s*:\s*([^;]+)/i.exec(cell?.attrs?.style || "");
      return match ? match[1].trim() : null;
    } catch {
      return null;
    }
  };

  const renderPalette = (current: string | null, apply: (color: string) => void, removeLabel: string, remove: () => void) => (
    <>
      <div className="grid gap-0.5" style={{ gridTemplateColumns: "repeat(8, 1fr)" }}>
        {TEXT_COLORS.map((color) => {
          const name = tToolbar(`colors.${TEXT_COLOR_NAMES[color]}`);
          return (
            <button
              key={color}
              type="button"
              role="menuitemradio"
              aria-checked={current === color}
              aria-label={name}
              title={name}
              data-grid-item=""
              onClick={() => apply(color)}
              className={cn(
                "w-4 h-4 border border-border/60 rounded-[2px] transition-transform hover:scale-110 focus-visible:scale-110",
                current === color && "ring-1 ring-ring ring-offset-1"
              )}
              style={{ backgroundColor: color }}
            />
          );
        })}
      </div>
      <div className="h-px bg-border my-1.5" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="flex items-center gap-2 px-2 py-1 text-sm rounded hover:bg-accent focus-visible:bg-accent text-start w-full"
        onClick={remove}
      >
        <RemoveFormatting className="w-4 h-4" aria-hidden /> {removeLabel}
      </button>
    </>
  );

  const tableMenuItem = (icon: React.ReactNode, label: string, run: () => void, destructive = false) => (
    <button
      type="button"
      role="menuitem"
      className={cn(
        "flex items-center gap-2 px-2 py-1.5 text-sm rounded hover:bg-accent focus-visible:bg-accent text-start",
        destructive && "text-destructive"
      )}
      onClick={() => { run(); setTableMenuOpen(false); }}
    >
      {icon} {label}
    </button>
  );

  return (
    <div className={cn("flex flex-col", hasError && "ring-2 ring-red-500 dark:ring-red-400 rounded", className)}>
      {/* Toolbar - sticky within the composer's scroll container so it stays
          visible while editing long bodies. Its background is the colour
          bg-muted/30 gives over the page, made opaque: the same at rest, and
          body text scrolling underneath stays hidden instead of showing
          through, which a backdrop blur alone did not guarantee (browsers
          that skip backdrop-filter drew the text sharp under the buttons). */}
      <div
        ref={toolbarRef}
        data-testid="rich-text-toolbar"
        data-editor-toolbar=""
        role="toolbar"
        aria-label={tComposer("formatting")}
        onKeyDown={onToolbarKeyDown}
        onFocus={onToolbarFocus}
        className={cn(
          "sticky z-20 flex flex-wrap items-center gap-0.5 px-3 py-1.5 bg-[color-mix(in_oklab,var(--color-muted)_30%,var(--color-background))]",
          toolbarPlacement === 'bottom'
            ? "order-last bottom-0 mx-2 mb-1 rounded-lg border border-border/60 shadow-sm"
            : "top-0 border-b border-border/50",
          toolbarPlacement === 'hidden' && "hidden",
        )}
      >
        {/* Font size - two baseline-aligned A's read as "size" at a glance;
            once a size is chosen the button shows that number instead. */}
        {!short && <>
        <div ref={fontSizeWrapperRef} className="relative">
          <ToolbarButton
            ref={fontSizeButtonRef}
            item="font-size"
            active={fontSizeMenuOpen || !!currentFontSize}
            popup="menu"
            expanded={fontSizeMenuOpen}
            onClick={() => setFontSizeMenuOpen((v) => !v)}
            title={currentFontSize ? `${tToolbar("font_size")}: ${currentFontSize}` : tToolbar("font_size")}
          >
            {currentFontSize ? (
              <span className="text-xs font-semibold min-w-6 text-center leading-4 tabular-nums">
                {currentFontSize.replace("px", "")}
              </span>
            ) : (
              <span className="flex items-baseline justify-center leading-none" aria-hidden>
                <span className="text-sm font-semibold">A</span>
                <span className="text-[0.5625rem] font-semibold">A</span>
              </span>
            )}
          </ToolbarButton>
          {fontSizeMenuOpen && (
            <ToolbarPopover
              label={tToolbar("font_size")}
              role="menu"
              triggerRef={fontSizeButtonRef}
              onClose={() => setFontSizeMenuOpen(false)}
              className="p-1 min-w-[64px]"
            >
              {FONT_SIZES.map((size) => (
                <button
                  key={size}
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentFontSize === size}
                  onClick={() => {
                    editor.chain().focus().setFontSize(size).run();
                    setFontSizeMenuOpen(false);
                  }}
                  className={cn(
                    "block w-full text-start px-2 py-1 rounded hover:bg-accent focus-visible:bg-accent transition-colors",
                    currentFontSize === size && "bg-accent text-accent-foreground"
                  )}
                  style={{ fontSize: size, lineHeight: 1.4 }}
                >
                  {size}
                </button>
              ))}
              <div className="h-px bg-border my-1" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="flex items-center gap-2 px-2 py-1 text-sm rounded hover:bg-accent focus-visible:bg-accent text-start w-full"
                onClick={() => {
                  editor.chain().focus().unsetFontSize().run();
                  setFontSizeMenuOpen(false);
                }}
              >
                <RemoveFormatting className="w-4 h-4" aria-hidden /> {tToolbar("font_size_default")}
              </button>
            </ToolbarPopover>
          )}
        </div>

        {place("font", <div ref={fontWrapperRef} className="relative">
          <ToolbarButton
            ref={fontButtonRef}
            item="font"
            active={fontMenuOpen || !!currentFont}
            popup="menu"
            expanded={fontMenuOpen}
            onClick={() => setFontMenuOpen((v) => !v)}
            title={currentFont ? `${tFont("font.label")}: ${currentFont.name}` : tFont("font.label")}
          >
            <Typeface className="w-4 h-4" />
          </ToolbarButton>
          {fontMenuOpen && (
            <ToolbarPopover
              label={tFont("font.label")}
              role="menu"
              triggerRef={fontButtonRef}
              onClose={() => setFontMenuOpen(false)}
              className="p-1 w-max"
            >
              {COMPOSE_FONTS.map((font) => (
                <button
                  key={font.name}
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentFont === font}
                  onClick={() => {
                    editor.chain().focus().setFontFamily(font.stack).run();
                    setFontMenuOpen(false);
                  }}
                  className={cn(
                    "block w-full text-start px-2 py-1 text-sm rounded hover:bg-accent focus-visible:bg-accent transition-colors",
                    currentFont === font && "bg-accent text-accent-foreground"
                  )}
                  style={{ fontFamily: font.stack }}
                >
                  {font.name}
                </button>
              ))}
              <div className="h-px bg-border my-1" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="flex items-center gap-2 px-2 py-1 text-sm rounded hover:bg-accent focus-visible:bg-accent text-start w-full"
                onClick={() => {
                  editor.chain().focus().unsetFontFamily().run();
                  setFontMenuOpen(false);
                }}
              >
                <RemoveFormatting className="w-4 h-4" aria-hidden /> {tFont("compose_font.default")}
              </button>
            </ToolbarPopover>
          )}
        </div>)}

        <ToolbarSeparator />
        </>}

        <ToolbarButton
          item="bold"
          pressed={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
          title={tToolbar("bold")}
        >
          <Bold className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="italic"
          pressed={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          title={tToolbar("italic")}
        >
          <Italic className="w-4 h-4" />
        </ToolbarButton>
        {short ? underlineButton : place("marks", <>
        {underlineButton}
        <ToolbarButton
          item="strike"
          pressed={editor.isActive("strike")}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          title={tToolbar("strikethrough")}
        >
          <Strikethrough className="w-4 h-4" />
        </ToolbarButton>
        </>)}
        {!short && <>
        <div ref={colorWrapperRef} className="relative">
          <ToolbarButton
            ref={colorButtonRef}
            item="text-color"
            active={!!currentColor}
            popup="menu"
            expanded={colorMenuOpen}
            onClick={() => setColorMenuOpen((v) => !v)}
            title={tToolbar("text_color")}
          >
            {/* The icon itself previews the active colour - no layout shift. */}
            <Baseline className="w-4 h-4" style={{ color: currentColor || undefined }} />
          </ToolbarButton>
          {colorMenuOpen && (
            <ToolbarPopover
              label={tToolbar("text_color")}
              role="menu"
              columns={8}
              triggerRef={colorButtonRef}
              onClose={() => setColorMenuOpen(false)}
              className="p-2"
            >
              {renderPalette(
                currentColor,
                (color) => {
                  editor.chain().focus().setColor(color).run();
                  setColorMenuOpen(false);
                },
                tToolbar("remove_color"),
                () => {
                  editor.chain().focus().unsetColor().run();
                  setColorMenuOpen(false);
                }
              )}
            </ToolbarPopover>
          )}
        </div>
        {/* Background color - same palette, same grid and same swatch
            styling as the text-colour picker above, so the two controls
            read as siblings. The highlighter glyph previews the active
            tint on its little bar. Inline style="background-color: …"
            survives email round-trips like `color` does. */}
        <div ref={bgColorWrapperRef} className="relative">
          <ToolbarButton
            ref={bgColorButtonRef}
            item="background-color"
            active={!!currentBgColor}
            popup="menu"
            expanded={bgColorMenuOpen}
            onClick={() => setBgColorMenuOpen((v) => !v)}
            title={tToolbar("background_color")}
          >
            <span className="relative inline-flex items-center justify-center">
              <Highlighter className="w-4 h-4" />
              <span
                aria-hidden
                className="absolute -bottom-[3px] left-1/2 h-[3px] w-3 -translate-x-1/2 rounded-[1px] border border-border/40"
                style={{ backgroundColor: currentBgColor || undefined }}
              />
            </span>
          </ToolbarButton>
          {bgColorMenuOpen && (
            <ToolbarPopover
              label={tToolbar("background_color")}
              role="menu"
              columns={8}
              triggerRef={bgColorButtonRef}
              onClose={() => setBgColorMenuOpen(false)}
              className="p-2"
            >
              {renderPalette(
                currentBgColor,
                (color) => {
                  editor.chain().focus().setBackgroundColor(color).run();
                  setBgColorMenuOpen(false);
                },
                tToolbar("remove_background_color"),
                () => {
                  editor.chain().focus().unsetBackgroundColor().run();
                  setBgColorMenuOpen(false);
                }
              )}
            </ToolbarPopover>
          )}
        </div>
        </>}

        <ToolbarSeparator />

        {place("headings", <>
        <ToolbarButton
          item="heading-1"
          pressed={editor.isActive("heading", { level: 1 })}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          title={tToolbar("heading_1")}
        >
          <Heading1 className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="heading-2"
          pressed={editor.isActive("heading", { level: 2 })}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          title={tToolbar("heading_2")}
        >
          <Heading2 className="w-4 h-4" />
        </ToolbarButton>

        <ToolbarSeparator />
        </>)}

        <ToolbarButton
          item="bullet-list"
          pressed={editor.isActive("bulletList")}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          title={tToolbar("bullet_list")}
        >
          <List className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="ordered-list"
          pressed={editor.isActive("orderedList")}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          title={tToolbar("ordered_list")}
        >
          <ListOrdered className="w-4 h-4" />
        </ToolbarButton>
        {place("blocks", <>
        <ToolbarButton
          item="quote"
          pressed={editor.isActive("blockquote")}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          title={tToolbar("quote")}
        >
          <Quote className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="code-block"
          pressed={editor.isActive("codeBlock")}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          title={tToolbar("code_block")}
        >
          <Code className="w-4 h-4" />
        </ToolbarButton>
        </>)}

        <ToolbarSeparator />

        {place("align", <>
        <ToolbarButton
          item="align-left"
          pressed={editor.isActive({ textAlign: "left" })}
          onClick={() => editor.chain().focus().setTextAlign("left").run()}
          title={tToolbar("align_left")}
        >
          <AlignLeft className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="align-center"
          pressed={editor.isActive({ textAlign: "center" })}
          onClick={() => editor.chain().focus().setTextAlign("center").run()}
          title={tToolbar("align_center")}
        >
          <AlignCenter className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="align-right"
          pressed={editor.isActive({ textAlign: "right" })}
          onClick={() => editor.chain().focus().setTextAlign("right").run()}
          title={tToolbar("align_right")}
        >
          <AlignRight className="w-4 h-4" />
        </ToolbarButton>

        {rtlEditingSupport && (
          <ToolbarButton
            item="text-direction"
            pressed={
              (editor.getAttributes("paragraph").dir || editor.getAttributes("heading").dir) === "rtl"
            }
            onClick={() => {
              const cur =
                editor.getAttributes("paragraph").dir || editor.getAttributes("heading").dir;
              editor.chain().focus().setTextDirection(cur === "rtl" ? "ltr" : "rtl").run();
            }}
            title={tToolbar("text_direction")}
          >
            <TextDirectionRtl className="w-4 h-4" />
          </ToolbarButton>
        )}

        <ToolbarSeparator />
        </>)}

        <ToolbarButton
          item="link"
          active={editor.isActive("link")}
          popup="dialog"
          expanded={!!linkDialog}
          onClick={addLink}
          title={tToolbar("link")}
        >
          <LinkIcon className="w-4 h-4" />
        </ToolbarButton>

        {pictureFromWeb && (
          <ToolbarButton
            item="picture"
            popup="dialog"
            expanded={pictureDialog}
            onClick={() => {
              const btn = toolbarRef.current?.querySelector<HTMLElement>('[data-toolbar-item="picture"]') ?? null;
              pictureButtonRef.current = btn;
              setPictureAnchor(captureVisibleAnchorRect(btn));
              setPictureDialog(true);
            }}
            title={tPicture("button")}
          >
            <ImageIcon className="w-4 h-4" />
          </ToolbarButton>
        )}

        {imageSelected && (
          <ToolbarButton
            item="image-alt"
            popup="dialog"
            expanded={!!altRequest}
            onClick={() => setAltQueue((queue) => [...queue, { pos: editor.state.selection.from }])}
            title={tComposer("image_alt.edit")}
          >
            <ImageIcon className="w-4 h-4" />
          </ToolbarButton>
        )}

        {place("table", <div ref={tableWrapperRef} className="relative">
          <ToolbarButton
            ref={tableButtonRef}
            item="table"
            active={editor.isActive("table")}
            popup={editor.isActive("table") ? "menu" : "dialog"}
            expanded={tableMenuOpen}
            onClick={() => setTableMenuOpen((v) => !v)}
            title={tToolbar("table")}
          >
            <TableIcon className="w-4 h-4" />
          </ToolbarButton>
          {tableMenuOpen && (
            editor.isActive("table") ? (
              <ToolbarPopover
                label={tToolbar("table")}
                role="menu"
                triggerRef={tableButtonRef}
                onClose={() => setTableMenuOpen(false)}
                className="p-2 min-w-[200px]"
              >
                <div className="flex flex-col gap-0.5">
                  {tableMenuItem(<RowInsertTop className="w-4 h-4" aria-hidden />, tToolbar("add_row_above"), () => editor.chain().focus().addRowBefore().run())}
                  {tableMenuItem(<RowInsertBottom className="w-4 h-4" aria-hidden />, tToolbar("add_row_below"), () => editor.chain().focus().addRowAfter().run())}
                  {tableMenuItem(<ColumnInsertLeft className="w-4 h-4" aria-hidden />, tToolbar("add_column_before"), () => editor.chain().focus().addColumnBefore().run())}
                  {tableMenuItem(<ColumnInsertRight className="w-4 h-4" aria-hidden />, tToolbar("add_column_after"), () => editor.chain().focus().addColumnAfter().run())}
                  {/* Cell background colour - its own submenu so the
                      palette does not crowd the insert/delete items. The
                      nested popover renders inside this menu's DOM, so
                      clicking a swatch never reads as an outside click. */}
                  <div className="relative">
                    <button
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      aria-expanded={cellBgMenuOpen}
                      ref={cellBgButtonRef}
                      className="flex items-center gap-2 px-2 py-1.5 text-sm rounded hover:bg-accent focus-visible:bg-accent text-start w-full"
                      onClick={() => setCellBgMenuOpen((v) => !v)}
                    >
                      <Highlighter className="w-4 h-4" aria-hidden /> {tToolbar("cell_background")}
                      <ChevronRight className="w-3 h-3 ms-auto opacity-60" aria-hidden />
                    </button>
                    {cellBgMenuOpen && (
                      <ToolbarPopover
                        label={tToolbar("cell_background")}
                        role="menu"
                        columns={8}
                        triggerRef={cellBgButtonRef}
                        onClose={() => setCellBgMenuOpen(false)}
                        className="p-2"
                      >
                        {renderPalette(
                          currentCellBackground(),
                          (color) => {
                            editor.chain().focus().setCellBackground(color).run();
                            setCellBgMenuOpen(false);
                            setTableMenuOpen(false);
                          },
                          tToolbar("remove_background_color"),
                          () => {
                            editor.chain().focus().setCellBackground(null).run();
                            setCellBgMenuOpen(false);
                            setTableMenuOpen(false);
                          }
                        )}
                      </ToolbarPopover>
                    )}
                  </div>
                  <div className="h-px bg-border my-1" role="separator" />
                  {tableMenuItem(<RowRemove className="w-4 h-4" aria-hidden />, tToolbar("delete_row"), () => editor.chain().focus().deleteRow().run())}
                  {tableMenuItem(<ColumnRemove className="w-4 h-4" aria-hidden />, tToolbar("delete_column"), () => editor.chain().focus().deleteColumn().run())}
                  {tableMenuItem(<Rows3 className="w-4 h-4" aria-hidden />, tToolbar("toggle_header_row"), () => editor.chain().focus().toggleHeaderRowStyled().run())}
                  <div className="h-px bg-border my-1" role="separator" />
                  {tableMenuItem(<TableOff className="w-4 h-4" aria-hidden />, tToolbar("delete_table"), () => editor.chain().focus().deleteTable().run(), true)}
                </div>
              </ToolbarPopover>
            ) : (
              <ToolbarPopover
                label={tToolbar("table")}
                role="dialog"
                columns={TABLE_PICKER_COLS}
                triggerRef={tableButtonRef}
                onClose={() => setTableMenuOpen(false)}
                className="p-2 min-w-[200px]"
              >
                <TableSizePicker
                  onPick={(rows, cols) => {
                    editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
                    setTableMenuOpen(false);
                  }}
                />
              </ToolbarPopover>
            )
          )}
        </div>)}

        {place("history", <>
        <ToolbarSeparator />

        <ToolbarButton
          item="format-painter"
          pressed={painter !== null}
          onClick={armPainter}
          onMouseDown={(event) => event.preventDefault()}
          title={tToolbar("format_painter")}
        >
          <FormatPainter className="w-4 h-4" />
        </ToolbarButton>

        <ToolbarButton
          item="clear-formatting"
          onClick={() => editor.chain().focus().clearNodes().unsetAllMarks().run()}
          title={tToolbar("clear_formatting")}
        >
          <RemoveFormatting className="w-4 h-4" />
        </ToolbarButton>

        <ToolbarSeparator />

        <ToolbarButton
          item="undo"
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().undo()}
          title={tToolbar("undo")}
        >
          <Undo className="w-4 h-4" />
        </ToolbarButton>
        <ToolbarButton
          item="redo"
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().redo()}
          title={tToolbar("redo")}
        >
          <Redo className="w-4 h-4" />
        </ToolbarButton>
        </>)}

        {extraCount > 0 && (() => {
          // The plugin buttons past what the row holds go behind More, after its groups.
          const shown = Math.min(extraCount, fold.extras);
          const button = (action: ToolbarExtraAction) => (
            <ToolbarButton
              key={action.key}
              item={`extra:${action.key}`}
              onClick={action.onClick}
              onMouseDown={(event) => event.preventDefault()}
              title={action.label}
            >
              {action.icon}
            </ToolbarButton>
          );
          if (shown < extraCount) overflow.push(<React.Fragment key="extras">{extraActions.slice(shown).map(button)}</React.Fragment>);
          return shown > 0 ? <><ToolbarSeparator />{extraActions.slice(0, shown).map(button)}</> : null;
        })()}

        {overflow.length > 0 && (
          <div ref={moreWrapperRef} className="relative">
            <ToolbarButton
              ref={moreButtonRef}
              item="more-formatting"
              popup="dialog"
              expanded={moreOpen}
              // The armed painter sits behind this button when its group is
              // folded away: light the button up, or nothing on the row
              // would say the painter is on.
              active={painter !== null && folded.has("history")}
              onClick={() => setMoreOpen((v) => !v)}
              title={tWindows("more_formatting")}
            >
              <MoreVertical className="w-4 h-4" />
            </ToolbarButton>
            {moreOpen && (
              <ToolbarPopover
                label={tWindows("more_formatting")}
                role="dialog"
                triggerRef={moreButtonRef}
                onClose={() => setMoreOpen(false)}
                className="p-1 flex w-max max-w-[16rem] flex-wrap items-center gap-0.5"
              >
                <div data-toolbar-more-panel="" className="contents">
                  {overflow}
                </div>
              </ToolbarPopover>
            )}
          </div>
        )}
      </div>

      {/* Editor */}
      <EditorContent editor={editor} />

      {selectionToolbar && toolbarPlacement === 'hidden' && (
        <SelectionFormatBar editor={editor} onLink={addLink} />
      )}

      <MentionChipCard
        editor={editor}
        recipients={mentionCandidates}
        findContacts={findMentionContacts}
        addsTo={mentionAddsTo}
        onAdd={onMentionAdd}
      />

      {mention && mention.items.length > 0 && createPortal(
        <RecipientMentionList
          ref={mentionListRef}
          editor={mention.editor}
          items={mention.items}
          command={mention.command}
          mount={mention.mount}
        />,
        document.body
      )}

      {pictureFromWeb && (
        <ImageUrlDialog
          isOpen={pictureDialog}
          onClose={() => { setPictureDialog(false); setPictureAnchor(null); }}
          onSubmit={({ src, alt }) => {
            editor.chain().focus().insertContent({ type: "image", attrs: { src, alt: alt || null } }).run();
          }}
          anchorRect={pictureAnchor}
          anchorRef={pictureButtonRef}
        />
      )}

      <LinkDialog
        isOpen={!!linkDialog}
        onClose={() => setLinkDialog(null)}
        defaultText={linkDialog?.text ?? ""}
        defaultHref={linkDialog?.href ?? ""}
        onSubmit={({ text, href }) => applyLink({ text, href: withLinkScheme(href) })}
        onRemove={linkDialog?.href ? removeLink : undefined}
        anchorRect={linkDialog?.anchorRect ?? null}
        anchorRef={linkButtonRef}
      />

      <ImageAltDialog
        isOpen={!!altTarget}
        currentAlt={altTarget?.alt ?? null}
        src={altTarget?.src}
        anchorRect={altTarget ? (() => {
          const dom = editor.view.nodeDOM(altTarget.pos);
          if (dom instanceof HTMLElement) {
            const r = captureVisibleAnchorRect(dom);
            if (r) return r;
          }
          return captureVisibleAnchorRect(toolbarRef.current?.querySelector<HTMLElement>('[data-toolbar-item="image-alt"]') ?? null);
        })() : null}
        onSave={(alt) => {
          const target = findAltTarget(editor, altRequest);
          if (!target) return;
          editor.chain().command(({ tr }) => {
            const node = tr.doc.nodeAt(target.pos);
            if (!node) return false;
            tr.setNodeMarkup(target.pos, undefined, { ...node.attrs, alt });
            return true;
          }).run();
        }}
        onClose={() => setAltQueue((queue) => queue.slice(1))}
      />
    </div>
  );
}
