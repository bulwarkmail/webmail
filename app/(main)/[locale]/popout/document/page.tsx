import { PopoutDocumentApp } from "@/components/popout/popout-document-app";

// A document in a browser tab or window of its own (lib/documents). Not in Lite:
// scripts/lite removes this tree, and there is no document editor there.
export default function PopoutDocumentPage() {
  return <PopoutDocumentApp />;
}
