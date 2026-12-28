'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import type { Editor } from '@tiptap/react';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { PluginAttachmentUpload } from '@/lib/plugin-types';
import { generateUUID } from '@/lib/uuid';
import { escapeHtml } from '@/lib/html-escape';
import { getPlainTextSignature } from '@/lib/signature-utils';
import { useAuthStore } from '@/stores/auth-store';
import { whenPluginsStarted } from '@/stores/plugin-store';
import { deliverLinkParams } from '@/lib/plugin-composer-hooks';
import { insertFileBlock } from './linked-files-node';
import { useFileBlockWords } from './use-file-block-words';
import type { ComposerAttachment } from './composer-attachments';
import { QUOTE_START, type SignatureIdentityLike } from './compose-format';
import type { ComposerDraftData } from './email-composer';
import { asPluginWrite, registerComposer } from "@/lib/plugin-sandbox/composer-registry";
import { MAX_PLUGIN_FETCH_BYTES } from "@/lib/plugin-sandbox/host-api-input";
import { addFileBlockToHtml, fileBlockText, type FileBlock } from "@/lib/compose/file-links";
import { plainOwnRange, readOwnContent, readSelection as readEditorSelection, replaceOwnContent, replaceSelection as replaceEditorSelection, replaceInputText, replaceTextareaRange, textToEditorHtml, type OwnTextOptions } from "@/lib/plugin-sandbox/composer-edit";

/** Longest text a plugin may insert into the message at once. */
const MAX_PLUGIN_INSERT_LENGTH = 100_000;

interface Bridge {
  mode: ComposerDraftData['mode'];
  initialData: ComposerDraftData | null | undefined;
  composerClient: IJMAPClient | null | undefined;
  composerAccountId: string | undefined;
  signatureIdentity: SignatureIdentityLike;
  pluginComposerId: string | null;
  setPluginComposerId: (id: string) => void;
  plainTextModeRef: RefObject<boolean>;
  bodyRef: RefObject<HTMLTextAreaElement | null>;
  editorRef: RefObject<Editor | null>;
  subjectInputRef: RefObject<HTMLInputElement | null>;
  attachmentsRef: RefObject<ComposerAttachment[]>;
  draftSnapshotRef: RefObject<() => {
    subject: string; to: string[]; cc: string[]; bcc: string[]; identityId: string;
  }>;
  insertIntoTextarea: (textarea: HTMLTextAreaElement, value: string) => void;
  handlePluginAttachmentAdd: (raw: PluginAttachmentUpload, sourceAccountId?: string) => Promise<boolean>;
  setSubject: (text: string) => void;
  setBody: (change: (body: string) => string) => void;
  /** True while a plugin sends the message: no writes go in then. */
  lockedRef: RefObject<boolean>;
}

export function useComposerPluginBridge({
  mode, initialData, composerClient, composerAccountId, signatureIdentity, pluginComposerId,
  setPluginComposerId, plainTextModeRef, bodyRef, editorRef, subjectInputRef, attachmentsRef,
  draftSnapshotRef, insertIntoTextarea, handlePluginAttachmentAdd, setSubject, setBody, lockedRef,
}: Bridge) {
  const tQuote = useTranslations('quote_header');
  const fileBlockWords = useFileBlockWords();
  // Plugins write into the message through these (slot props, gated by the
  // catalogue): plain text at the caret, replacing the selection, so a
  // rewrite of a selected paragraph is one call and Ctrl+Z takes it back in
  // the rich editor. Stable, so the slot iframes don't get new props.
  const pluginInsertText = useCallback((value: unknown) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PLUGIN_INSERT_LENGTH) return false;
    if (lockedRef.current) return false;
    return asPluginWrite(() => {
      if (plainTextModeRef.current) {
        const textarea = bodyRef.current;
        if (!textarea) return false;
        insertIntoTextarea(textarea, value);
        return true;
      }
      const editor = editorRef.current;
      if (!editor) return false;
      const html = value.split(/\r?\n\r?\n/).map((para) => `<p>${escapeHtml(para).replace(/\r?\n/g, '<br>')}</p>`).join('');
      editor.chain().focus().insertContent(html).run();
      return true;
    });
  // The bridge keeps its first handlers and reads live values from refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pluginSelectedText = useCallback(() => {
    if (plainTextModeRef.current) {
      const textarea = bodyRef.current;
      if (!textarea) return '';
      return textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0);
    }
    const editor = editorRef.current;
    if (!editor) return '';
    const { from, to } = editor.state.selection;
    return editor.state.doc.textBetween(from, to, '\n\n');
  // The bridge keeps its first handlers and reads live values from refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Plugins read and change this message through api.composer, with the id
  // this composer hands out in its action clicks and slot props (see
  // composer-registry.ts). The rich editor is changed only through its own
  // transactions, so one Ctrl+Z takes an edit back; the user's own text ends
  // at the signature and the quote (composer-edit.ts).
  const pluginEditOptsRef = useRef<OwnTextOptions & { signature: string }>({ signature: '' });
  pluginEditOptsRef.current = {
    replyLike: mode === 'reply' || mode === 'replyAll' || mode === 'forward',
    forwardedSeparator: tQuote('forwarded_separator'),
    signature: getPlainTextSignature(signatureIdentity),
  };
  // The files the message links to go at its end, in the format it has now:
  // the block with Download buttons, or lines of text under the user's own.
  // Whether lines for a file went into the plain text, which can't tell.
  const plainFileLinksRef = useRef(false);
  const addFileLinks = (block: FileBlock): boolean => {
    if (lockedRef.current) return false;
    return asPluginWrite(() => {
      if (!plainTextModeRef.current) {
        const editor = editorRef.current;
        if (editor) return insertFileBlock(editor, block, pluginEditOptsRef.current);
        setBody((html) => addFileBlockToHtml(html, block, fileBlockWords, QUOTE_START));
        return true;
      }
      const textarea = bodyRef.current;
      if (!textarea) return false;
      const at = plainOwnRange(textarea.value, pluginEditOptsRef.current).to;
      // Not through the editing command: it needs the focus, and an upload
      // can finish while the user types elsewhere.
      textarea.setRangeText(`${at > 0 ? '\n\n' : ''}${fileBlockText(block)}`, at, at, 'preserve');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      plainFileLinksRef.current = true;
      return true;
    });
  };
  const addFileLinksRef = useRef(addFileLinks);
  addFileLinksRef.current = addFileLinks;
  const pluginAttachRef = useRef(handlePluginAttachmentAdd);
  pluginAttachRef.current = handlePluginAttachmentAdd;
  const pluginAttachmentIdsRef = useRef(new WeakMap<ComposerAttachment, string>());
  // Read live draft data without re-registering the composer on every edit.
  const pluginData = {
    readMetadata: () => {
      const draft = draftSnapshotRef.current();
      return {
        subject: draft.subject, to: draft.to, cc: draft.cc, bcc: draft.bcc,
        accountKey: composerAccountId ?? '', identityId: draft.identityId,
        pending: attachmentsRef.current.some(att => att.uploading || att.error || !att.blobId),
        attachments: attachmentsRef.current.flatMap(att => {
          if (!att.blobId || att.uploading || att.error) return [];
          const id = pluginAttachmentIdsRef.current.get(att) ?? generateUUID();
          pluginAttachmentIdsRef.current.set(att, id);
          return [{ id, name: att.name, type: att.type || 'application/octet-stream', size: att.size }];
        }),
      };
    },
    readAttachment: async (attachmentId: string) => {
      const file = attachmentsRef.current.find(att => pluginAttachmentIdsRef.current.get(att) === attachmentId && !att.uploading && !att.error);
      if (!file?.blobId) throw new Error('attachment_unavailable');
      let owner = composerClient;
      if (file.sourceAccountId && file.sourceAccountId !== composerAccountId) owner = useAuthStore.getState().getClientForAccount(file.sourceAccountId) ?? null;
      if (!owner) throw new Error('attachment_unavailable');
      const blob = await owner.fetchBlob(file.blobId, file.name, file.type);
      if (blob.size > MAX_PLUGIN_FETCH_BYTES) throw new Error('composer.readAttachment: attachment exceeds 25 MiB');
      return { name: file.name, type: file.type || blob.type, size: blob.size, data: await blob.arrayBuffer() };
    },
  };
  const pluginDataRef = useRef(pluginData);
  pluginDataRef.current = pluginData;
  useEffect(() => {
    const plainRange = (value: string) => plainOwnRange(value, pluginEditOptsRef.current);
    const { id, unregister } = registerComposer({
      readMetadata: () => pluginDataRef.current.readMetadata(),
      readAttachment: (attachmentId) => pluginDataRef.current.readAttachment(attachmentId),
      readBody: () => {
        if (plainTextModeRef.current) {
          const value = bodyRef.current?.value ?? '';
          const { from, to } = plainRange(value);
          const text = value.slice(from, to);
          return { text, html: textToEditorHtml(text) };
        }
        const editor = editorRef.current;
        return editor ? readOwnContent(editor, pluginEditOptsRef.current) : { html: '', text: '' };
      },
      readSelection: () => {
        if (plainTextModeRef.current) {
          const textarea = bodyRef.current;
          const text = textarea ? textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0) : '';
          return { text, html: textToEditorHtml(text), empty: text.length === 0 };
        }
        const editor = editorRef.current;
        return editor ? readEditorSelection(editor) : { html: '', text: '', empty: true };
      },
      replaceBody: (html, text) => !lockedRef.current && asPluginWrite(() => {
        if (plainTextModeRef.current) {
          const textarea = bodyRef.current;
          if (!textarea) return false;
          const { from, to } = plainRange(textarea.value);
          return replaceTextareaRange(textarea, from, to, text);
        }
        const editor = editorRef.current;
        return !!editor && replaceOwnContent(editor, html, pluginEditOptsRef.current);
      }),
      replaceSelection: (html, text, { below }) => !lockedRef.current && asPluginWrite(() => {
        if (plainTextModeRef.current) {
          const textarea = bodyRef.current;
          if (!textarea) return false;
          const start = textarea.selectionStart ?? textarea.value.length;
          const end = textarea.selectionEnd ?? start;
          return below
            ? replaceTextareaRange(textarea, end, end, `\n\n${text}`)
            : replaceTextareaRange(textarea, start, end, text);
        }
        const editor = editorRef.current;
        return !!editor && replaceEditorSelection(editor, html, { below });
      }),
      setSubject: (text) => !lockedRef.current && asPluginWrite(() => {
        // Typed into the field, so Ctrl+Z there takes it back; the subject
        // state follows through the field's input event, and the draft saves
        // as after typing. The body keeps focus and caret when it had them.
        const editor = editorRef.current;
        const editorFocused = !plainTextModeRef.current && !!editor && !editor.isDestroyed && editor.isFocused;
        const textarea = plainTextModeRef.current ? bodyRef.current : null;
        const textareaFocused = !!textarea && document.activeElement === textarea;
        const caret = textarea ? [textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0] as const : null;
        const input = subjectInputRef.current;
        if (!input || !replaceInputText(input, text)) {
          // No subject line on screen (a docked reply): the value only.
          setSubject(text);
          return true;
        }
        if (editorFocused) editor.commands.focus();
        else if (textareaFocused && textarea && caret) {
          textarea.focus({ preventScroll: true });
          textarea.setSelectionRange(caret[0], caret[1]);
        }
        return true;
      }),
      addFileLinks: (block) => addFileLinksRef.current(block),
      attach: async (file) => !lockedRef.current && pluginAttachRef.current(file as PluginAttachmentUpload),
      attachFile: async ({ sourceAccountId, ...file }) => !lockedRef.current && pluginAttachRef.current(file as PluginAttachmentUpload, sourceAccountId),
    });
    setPluginComposerId(id);
    return unregister;
  // The bridge keeps its first handlers and reads live values from refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Parameters for plugins from the link this message came from, once per
  // composer, when the plugins have started.
  const linkParamsRef = useRef(initialData?.linkParams);
  useEffect(() => {
    const params = linkParamsRef.current;
    if (!pluginComposerId || !params) return;
    linkParamsRef.current = undefined;
    void deliverLinkParams(pluginComposerId, params, whenPluginsStarted);
  }, [pluginComposerId]);

  return { pluginInsertText, pluginSelectedText, pluginEditOptsRef, addFileLinks, plainFileLinksRef };
}
