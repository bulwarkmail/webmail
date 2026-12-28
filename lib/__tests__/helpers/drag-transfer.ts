import { activeLogin, markDrag } from '@/lib/drag-origin';

/** A drag's data in jsdom, which has none of its own. */
export class FakeDataTransfer {
  private data = new Map<string, string>();
  effectAllowed = '';
  dropEffect = '';
  files = [];
  get types(): string[] { return [...this.data.keys()]; }
  setData(type: string, value: string): void { this.data.set(type, value); }
  getData(type: string): string { return this.data.get(type) ?? ''; }
  setDragImage(): void {}
}

/** What a drag from another page carries: any data, and nothing that says where it began. */
export function foreignDrag(data: Record<string, string>): DataTransfer {
  const transfer = new FakeDataTransfer();
  for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
  return transfer as unknown as DataTransfer;
}

/** A drag that began in a window of this browser, of what belongs to `owner`. */
export function draggedData(data: Record<string, string>, owner = activeLogin()): DataTransfer {
  const transfer = foreignDrag(data);
  markDrag(transfer, owner);
  return transfer;
}
