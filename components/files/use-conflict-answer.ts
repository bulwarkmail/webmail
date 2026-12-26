import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { ANSWER_GUARD_MS } from "@/components/ui/ask-in-place";
import type { UploadConflictQuestion } from "@/components/files/upload-conflict-dialog";
import type { UploadConflictChoice } from "@/lib/files-upload-conflicts";

/**
 * What a click on one of the question's buttons answers; null calls the upload off.
 *
 * The next file's question comes in the same place at once, so a click must never go to
 * another file than it was meant for. Within the first half second, the button that answered
 * the question before is the second half of a double click; another one is a new answer.
 * After a click that didn't count, the next ones were meant for later files: none counts
 * until there was a pause.
 */
export function useConflictAnswer(question: UploadConflictQuestion | null, applyToAll: boolean) {
  const quiet = useRef({ until: 0, missed: false });
  useLayoutEffect(() => {
    quiet.current = { until: performance.now() + ANSWER_GUARD_MS, missed: false };
  }, [question]);

  return (choice: UploadConflictChoice | null) => (e: MouseEvent) => {
    if (!question) return;
    const { answer, after, remaining } = question;
    const now = performance.now();
    // A key press has no click count.
    if (e.detail > 0 && now < quiet.current.until && (quiet.current.missed || e.detail > 1 || !after || after === choice)) {
      quiet.current = { until: now + ANSWER_GUARD_MS, missed: true };
      return;
    }
    answer(choice && { choice, applyToAll: applyToAll && remaining > 1 });
  };
}
