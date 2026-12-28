import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useAskInPlace } from "../ask-in-place";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/i18n/catalog-ready", () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const answers: boolean[] = [];

function Rows({ placed = true, listed = true }: { placed?: boolean; listed?: boolean }) {
  const ask = useAskInPlace();
  const [note, setNote] = useState("");
  const remove = async () => {
    answers.push(await ask.confirm({ at: "team", title: "Delete calendar?", message: "Its events go too.", confirmText: "Delete", variant: "destructive" }));
  };
  const row = (
    <div>
      <input aria-label="note" value={note} onChange={(e) => setNote(e.target.value)} />
      <button onClick={() => void remove()}>Remove</button>
    </div>
  );
  return <>{listed && (placed ? ask.place("team", row) : row)}{ask.fallback}</>;
}

function Editor({ onClose }: { onClose: () => void }) {
  const ref = useFocusTrap({ isActive: true, onEscape: onClose });
  return <div ref={ref}><Rows /></div>;
}

const removeButton = () => screen.getByRole("button", { name: "Remove" });
async function askNow() {
  removeButton().focus();
  await act(async () => { fireEvent.click(removeButton()); });
  return screen.findByRole("group");
}

describe("a question asked in the row it is about", () => {
  beforeEach(() => { answers.length = 0; });

  it("takes the row's place, starts on Cancel and keeps what was typed", async () => {
    render(<Rows />);
    fireEvent.change(screen.getByLabelText("note"), { target: { value: "half a word" } });
    const question = await askNow();
    expect(question).toHaveAccessibleName("Delete calendar? Its events go too.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("button", { name: "cancel" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    await waitFor(() => expect(answers).toEqual([false]));
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByLabelText("note")).toHaveValue("half a word");
    expect(removeButton()).toHaveFocus();
  });

  it("answers no when its row goes away while it asks", async () => {
    const { rerender } = render(<Rows />);
    await askNow();
    rerender(<Rows listed={false} />);
    await waitFor(() => expect(answers).toEqual([false]));
    rerender(<Rows />);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("answers yes to the confirm button", async () => {
    render(<Rows />);
    await askNow();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(answers).toEqual([true]));
  });

  it("ignores the second click of a double click", async () => {
    render(<Rows />);
    await askNow();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }), { detail: 2 });
    expect(screen.getByRole("group")).toBeInTheDocument();
    expect(answers).toEqual([]);
  });

  it("keeps the second half of a double click off what moved under it, when it comes and when it goes", async () => {
    const opened = vi.fn();
    render(<><Rows /><button onMouseDown={opened} onClick={opened} onDoubleClick={opened}>Next message</button></>);
    const next = screen.getByRole("button", { name: "Next message" });
    const secondHalf = () => {
      fireEvent.mouseDown(next, { detail: 2 });
      fireEvent.click(next, { detail: 2 });
      fireEvent.doubleClick(next, { detail: 2 });
    };
    await askNow();
    secondHalf();
    expect(opened).not.toHaveBeenCalled();
    fireEvent.mouseDown(next, { detail: 1 });
    expect(opened).toHaveBeenCalledTimes(1);
    secondHalf();
    expect(opened).toHaveBeenCalledTimes(4);

    opened.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    await waitFor(() => expect(answers).toEqual([false]));
    secondHalf();
    expect(opened).not.toHaveBeenCalled();
  });

  it("closes only itself with Escape, not the editor around it", async () => {
    const onClose = vi.fn();
    render(<Editor onClose={onClose} />);
    await askNow();
    fireEvent.keyDown(screen.getByRole("button", { name: "cancel" }), { key: "Escape" });
    await waitFor(() => expect(answers).toEqual([false]));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks in a dialog when its row is not on the page", async () => {
    render(<Rows placed={false} />);
    await act(async () => { fireEvent.click(removeButton()); });
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveAccessibleName("Delete calendar?");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(answers).toEqual([true]));
  });

  it("answers no when the page goes away while it asks", async () => {
    const { unmount } = render(<Rows />);
    await askNow();
    unmount();
    await waitFor(() => expect(answers).toEqual([false]));
  });
});
