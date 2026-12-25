"use client";

import { useCallback, useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";

/**
 * What the format painter copies: the four marks the toolbar toggles and
 * the four textStyle attributes. Block formatting stays out: painting a
 * word out of a heading would turn its whole paragraph into one, and a
 * heading painted onto a list item lifts it out of its list.
 */
type PaintedFormat = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | null;
  backgroundColor: string | null;
  fontSize: string | null;
  fontFamily: string | null;
};

/** The painter while armed: the copied format, the selection it came from
 *  (so re-selecting that same range doesn't apply to itself), and whether a
 *  double click keeps it armed after each use. */
type PainterState = { format: PaintedFormat; from: number; to: number; sticky: boolean };

/**
 * The rich text editor's format painter. `painter` is set while it is armed;
 * `armPainter` is the toolbar button's click.
 */
export function useFormatPainter(editor: Editor | null) {
  // The format painter: one click copies the formatting at the selection and
  // applies it to the next selection, a double click keeps it armed for every
  // selection after that (a word processor's behaviour). Escape, or another
  // click on the button, puts it down.
  const [painter, setPainter] = useState<PainterState | null>(null);
  const armPainter = useCallback((event?: { detail?: number }) => {
    if (!editor) return;
    // A real double click is click(detail 1), click(detail 2), then dblclick:
    // the second click reaches this handler before any dblclick could, so the
    // double is recognised here by the click count, not by a dblclick handler
    // (a toggle there would find the painter already put down by this click).
    // Keyboard activation fires click with detail 0: a single arm.
    const double = (event?.detail ?? 0) >= 2;
    if (painter) {
      // The second click of a double click keeps it armed, and sticky.
      if (double) setPainter((current) => (current ? { ...current, sticky: true } : current));
      else setPainter(null);
      return;
    }
    const style = editor.getAttributes("textStyle");
    setPainter({
      format: {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        strike: editor.isActive("strike"),
        // `|| null`, not `?? null`: the Colour extension's parseHTML reads
        // element.style.color, and the CSSOM returns "" (not null) for a
        // property the span never set. A copied "" made the apply's
        // `color ?? backgroundColor ?? fontSize` pick the "" (not nullish),
        // so painting a font size or background colour with no source colour
        // took the no-textStyle branch and applied nothing at all.
        color: style.color || null,
        backgroundColor: style.backgroundColor || null,
        fontSize: style.fontSize || null,
        fontFamily: style.fontFamily || null,
      },
      from: editor.state.selection.from,
      to: editor.state.selection.to,
      // A double click that arms the painter outright: sticky from the start.
      sticky: double,
    });
    // For the keyboard: the mouse never leaves the editor focused (the
    // button suppresses the focus grab), but pressing the button with
    // Enter/Space does, so put it back — without scrolling, the toolbar
    // sits right beside the editor.
    editor.commands.focus(null, { scrollIntoView: false });
  }, [editor, painter]);
  // Applying is replace semantics, as in a word processor: the marks the
  // source didn't have come off the target too. A selection being dragged or
  // extended with shift+arrows fires selectionUpdate at every step, so the
  // apply waits for the selection to be finished: the pointer coming up, or
  // the Shift key after a shift+arrows extension (a pause mid-drag, or a
  // slow step of the extension, would otherwise paint the half-made
  // selection). A long-press on a phone ends the same way, with the finger
  // coming up.
  useEffect(() => {
    if (!editor || !painter) return;
    const apply = () => {
      const { from, to, empty } = editor.state.selection;
      // Still the selection it was armed with, or just a caret: keep waiting.
      if (empty || (from === painter.from && to === painter.to)) return;
      const { format } = painter;
      // No focus() here: the selection that triggers an apply was just made
      // in the editor, so it has the focus, and focus()'s rAF would clobber
      // the selection in jsdom tests.
      let chain = editor.chain();
      const toggles: [name: string, on: boolean][] = [
        ["bold", format.bold], ["italic", format.italic],
        ["underline", format.underline], ["strike", format.strike],
      ];
      for (const [name, on] of toggles) chain = on ? chain.setMark(name) : chain.unsetMark(name);
      const { color, backgroundColor, fontSize, fontFamily } = format;
      if (color ?? backgroundColor ?? fontSize ?? fontFamily) {
        // A null attribute clears just that one (how the extensions unsets work).
        chain = chain.setMark("textStyle", { color, backgroundColor, fontSize, fontFamily }).removeEmptyTextStyle();
      } else {
        chain = chain.unsetMark("textStyle");
      }
      chain.run();
      if (!painter.sticky) setPainter(null);
    };
    const onKeyUp = (event: KeyboardEvent) => { if (event.key === "Shift") apply(); };
    // A drag that starts in the text can end outside it (below the last
    // line, over the toolbar), where the pointer comes up on another element:
    // a press that began in the text counts wherever it ends.
    const dom = editor.view.dom;
    let pressedInText = false;
    const onPointerDown = () => { pressedInText = true; };
    const onPointerUp = (event: PointerEvent) => {
      const fromText = pressedInText || dom.contains(event.target as Node | null);
      pressedInText = false;
      if (fromText) apply();
    };
    dom.addEventListener("pointerdown", onPointerDown);
    dom.ownerDocument.addEventListener("pointerup", onPointerUp);
    dom.addEventListener("keyup", onKeyUp);
    return () => {
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.ownerDocument.removeEventListener("pointerup", onPointerUp);
      dom.removeEventListener("keyup", onKeyUp);
    };
  }, [editor, painter]);
  useEffect(() => {
    if (!painter) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPainter(null); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [painter]);
  // While armed, the editor's element says so. The composer handles Escape
  // in the capture phase, before this editor could, and closes on it; with
  // the attribute it leaves that one Escape to the painter instead, as it
  // already does for the "@" recipient list (the next Escape is the
  // composer's again).
  useEffect(() => {
    if (!editor || !painter) return;
    const dom = editor.view.dom;
    dom.setAttribute("data-format-painter", "armed");
    return () => dom.removeAttribute("data-format-painter");
  }, [editor, painter]);

  return { painter, armPainter };
}
