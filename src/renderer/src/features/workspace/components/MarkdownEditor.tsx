import { CrepeBuilder } from "@milkdown/crepe/builder";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import { blockEdit } from "@milkdown/crepe/feature/block-edit";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { table } from "@milkdown/crepe/feature/table";
import { serializerCtx, editorViewCtx, editorViewOptionsCtx, parserCtx } from "@milkdown/kit/core";
import { defaultUploader, uploadConfig } from "@milkdown/kit/plugin/upload";
import { bulletListSchema, listItemSchema, paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { liftListItem, splitListItem } from "@milkdown/kit/prose/schema-list";
import { findWrapping } from "@milkdown/kit/prose/transform";
import { Plugin } from "@milkdown/kit/prose/state";
import { $inputRule, $prose, $remark } from "@milkdown/kit/utils";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "@/shared/contract";
import type { DocumentAutosave } from "../document-autosave";
import type { EditorView } from "@milkdown/kit/prose/view";
import { ClipboardContextMenu, clipboardShortcuts, type ClipboardMenuPosition } from "./ClipboardContextMenu";

// Remark uses null for absent titles. Milkdown's image schema requires strings.
const imageTitles = $remark("documentImageTitles", () => () => tree => {
  function normalize(node: typeof tree | (typeof tree.children)[number]): void {
    if (node.type === "image") node.title ??= "";
    if ("children" in node) node.children.forEach(normalize);
  }
  normalize(tree);
});

const documentTodoShortcut = $inputRule(ctx => new InputRule(/^\[\] $/, (state, _match, start, end) => {
  const pos = state.doc.resolve(start);
  if (pos.parent.type !== paragraphSchema.type(ctx)) return null;

  const itemType = listItemSchema.type(ctx);
  const parent = pos.node(-1);
  const tr = state.tr.delete(start, end);
  if (parent.type === itemType && pos.index(-1) === 0) {
    if (parent.attrs.checked != null) return null;
    return tr.setNodeMarkup(pos.before(-1), itemType, { ...parent.attrs, checked: false });
  }

  const range = tr.doc.resolve(start).blockRange();
  const wrapping = range && findWrapping(range, bulletListSchema.type(ctx));
  if (!range || !wrapping) return null;
  return tr.wrap(range, wrapping.map(wrapper => wrapper.type === itemType
    ? { ...wrapper, attrs: { ...wrapper.attrs, checked: false } }
    : wrapper));
}));

function handleTodoKey(view: EditorView, event: KeyboardEvent): boolean {
  if (event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  const { state, dispatch } = view;
  const { $from, empty } = state.selection;
  const item = $from.node(-1);
  if (item?.type !== state.schema.nodes.list_item || item.attrs.checked == null) return false;

  if (event.key === "Enter" && $from.parent.content.size > 0) {
    return splitListItem(item.type)(state, tr => {
      // Reset only the new item, including when splitting in the middle of text.
      const next = tr.selection.$from;
      if (next.node(-1).attrs.checked !== false) {
        tr.setNodeAttribute(next.before(-1), "checked", false);
      }
      dispatch(tr);
    });
  }
  if ((event.key === "Backspace" || event.key === "Delete") && empty && $from.parentOffset === 0 && $from.index(-1) === 0) {
    return liftListItem(item.type)(state, dispatch);
  }
  return false;
}

function pasteFiles(editor: EditorView, files: DataTransfer): void {
  editor.focus();
  editor.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, cancelable: true, bubbles: true }));
}

export function MarkdownEditor({ document, autoFocus }: { document: DocumentAutosave; autoFocus: boolean }): React.ReactNode {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [menu, setMenu] = useState<ClipboardMenuPosition | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    let disposed = false;
    let ready = false;
    let syncing = false;
    let unsubscribe: (() => void) | undefined;
    let displayed = document.getSnapshot().content;
    setError(false);
    const editor = new CrepeBuilder({ root: host.current, defaultValue: displayed })
      .addFeature(toolbar)
      .addFeature(blockEdit)
      .addFeature(listItem)
      .addFeature(linkTooltip)
      .addFeature(table)
      .addFeature(placeholder, { text: "Start writing… Type / for blocks, or use Markdown formatting.", mode: "doc" });
    // Crepe's default blob URLs expire with the renderer. Keep the bytes in Markdown.
    editor.editor.config(ctx => {
      ctx.update(editorViewOptionsCtx, options => ({ ...options, handleKeyDown: handleTodoKey }));
      ctx.update(uploadConfig.key, options => ({ ...options, uploader: defaultUploader, enableHtmlFileUploader: true }));
    });
    editor.editor.use(imageTitles).use(documentTodoShortcut).use($prose((ctx) => new Plugin({
      filterTransaction(transaction) {
        if (syncing || !transaction.docChanged) return true;
        if (ctx.get(serializerCtx)(transaction.doc).length <= MAX_WORK_THREAD_DOCUMENT_LENGTH) return true;
        toast.error("Document is too large (maximum 2 million characters).");
        return false;
      },
      view: () => ({
        update(view, previous) {
          if (!ready || disposed || syncing || view.state.doc.eq(previous.doc)) return;
          // Capture every transaction synchronously. A debounced editor listener
          // can miss the final keystroke when switching threads or closing.
          displayed = ctx.get(serializerCtx)(view.state.doc);
          document.edit(displayed);
        }
      })
    })));
    void editor.create().then(() => {
      if (disposed) { void editor.destroy(); return; }
      ready = true;
      const synchronize = (): void => {
        const { content } = document.getSnapshot();
        if (content === displayed) return;
        editor.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const parsed = ctx.get(parserCtx)(content);
          if (!parsed) return;
          displayed = content;
          syncing = true;
          try {
            view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, parsed.content).setMeta("addToHistory", false));
          } finally {
            syncing = false;
          }
        });
      };
      unsubscribe = document.subscribe(synchronize);
      synchronize();
      editor.editor.action((ctx) => {
        const editorView = ctx.get(editorViewCtx);
        view.current = editorView;
        editorView.dom.setAttribute("aria-label", "Markdown document");
        editorView.dom.setAttribute("role", "textbox");
        editorView.dom.setAttribute("aria-multiline", "true");
        if (autoFocus) editorView.focus();
      });
    }).catch(() => { if (!disposed) setError(true); });
    return () => {
      disposed = true;
      view.current = null;
      setMenu(null);
      unsubscribe?.();
      void document.flush();
      if (ready) void editor.destroy();
    };
  }, [document, autoFocus]);
  const openMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (!view.current) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY });
  };
  const copy = async (cut: boolean): Promise<void> => {
    const editorView = view.current;
    if (!editorView || editorView.state.selection.empty) return;
    const state = editorView.state;
    const text = editorView.serializeForClipboard(state.selection.content()).text;
    try {
      await window.desktop.writeClipboard(text);
      if (cut && editorView.state.doc.eq(state.doc) && editorView.state.selection.eq(state.selection)) {
        editorView.focus();
        editorView.dispatch(state.tr.deleteSelection());
      }
    } catch {
      toast.error(cut ? "Could not cut document text." : "Could not copy document text.");
    }
  };
  const paste = async (): Promise<void> => {
    const editorView = view.current;
    if (!editorView) return;
    try {
      const items = await navigator.clipboard.read();
      const files = new DataTransfer();
      for (const item of items) {
        const type = item.types.find(type => type.startsWith("image/"));
        if (type) files.items.add(new File([await item.getType(type)], "image", { type }));
      }
      if (files.files.length) {
        if (view.current !== editorView) return;
        pasteFiles(editorView, files);
        return;
      }
      const text = await navigator.clipboard.readText();
      if (view.current !== editorView) return;
      editorView.focus();
      editorView.pasteText(text);
    } catch {
      toast.error("Could not paste clipboard contents.");
    }
  };
  // Milkdown handles HTML before files. Prefer the actual bitmap over a temporary HTML src.
  const pasteImage = (event: React.ClipboardEvent): void => {
    if (!view.current || !event.clipboardData.types.some(type => type.startsWith("text/"))) return;
    const files = new DataTransfer();
    for (const file of event.clipboardData.files) if (file.type.startsWith("image/")) files.items.add(file);
    if (!files.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    pasteFiles(view.current, files);
  };
  const hasSelection = Boolean(view.current && !view.current.state.selection.empty);
  return <>
    {error && <div role="alert">Could not open the editor. Reopen this document to retry.</div>}
    <div ref={host} className="markdown-editor" onPasteCapture={pasteImage} onContextMenu={openMenu} />
    {menu && <ClipboardContextMenu position={menu} canCopy={hasSelection} canCut={hasSelection}
      shortcuts={clipboardShortcuts(window.desktop.platform, "document")}
      onCopy={() => { void copy(false); }} onCut={() => { void copy(true); }} onPaste={() => { void paste(); }} onClose={() => setMenu(null)} />}
  </>;
}
