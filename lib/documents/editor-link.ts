/**
 * What Bulwark and an open editor say to each other: the messages WOPI editors post to the
 * page around their frame. Collabora says whether something is unsaved and confirms a save.
 * ONLYOFFICE and others say neither, so there Bulwark can't tell, and says that.
 */

export type SaveOutcome = 'saved' | 'failed' | 'unknown';

interface EditorMessage {
  MessageId?: string;
  Values?: Record<string, unknown> | null;
}

/** After this long an answer isn't coming any more. */
const ANSWER_LOST_MS = 30_000;

export interface EditorLinkOptions {
  /** The editor's window, while its frame shows the editor. */
  frame: () => Window | null;
  origin: string;
  readOnly: boolean;
  /** Something changed that `status` reads. */
  onChange?: () => void;
  /** The editor's own Close was used. */
  onClose?: () => void;
}

export class EditorLink {
  /** The editor reports its state: from its first report on. */
  private reports = false;
  private modified = false;
  /** Somebody has been in the editor: before that, nothing can be unsaved. */
  private touched = false;
  /** Something changed after the save that is running began: its answer doesn't cover that. */
  private changedSince = false;
  /** When the save was asked for whose answer is still out. */
  private askedAt: number | null = null;
  private readonly waiting = new Set<(outcome: SaveOutcome) => void>();

  constructor(private readonly options: EditorLinkOptions) {}

  /** 'clean': nothing to lose. 'unknown': it was used, and it doesn't say. */
  status(): 'clean' | 'modified' | 'unknown' {
    if (this.options.readOnly || !this.touched) return 'clean';
    if (!this.reports) return 'unknown';
    return this.modified ? 'modified' : 'clean';
  }

  noteFocus(): void {
    if (this.touched) return;
    this.touched = true;
    this.options.onChange?.();
  }

  /** True when the message was the editor's. Only its own frame is heard, and only from its origin. */
  receive(event: Pick<MessageEvent, 'source' | 'origin' | 'data'>): boolean {
    if (event.origin !== this.options.origin || !event.source || event.source !== this.options.frame()) return false;
    if (typeof event.data !== 'string') return false;
    let message: EditorMessage;
    try {
      message = JSON.parse(event.data) as EditorMessage;
    } catch {
      return false;
    }
    const values = message?.Values ?? {};
    switch (message?.MessageId) {
      case 'App_LoadingStatus':
        // Collabora stays silent until the page says it listens.
        this.post('Host_PostmessageReady');
        break;
      case 'Doc_ModifiedStatus':
        this.reports = true;
        this.modified = values.Modified === true;
        // It can only be modified by somebody using it, also one the page didn't notice.
        if (this.modified) this.touched = this.changedSince = true;
        this.options.onChange?.();
        break;
      case 'Action_Save_Resp':
        this.reports = true;
        this.askedAt = null;
        // Nothing to save is an answer, too.
        if (values.success !== true && values.result !== 'unmodified') this.settle('failed');
        else if (!this.changedSince) this.settle('saved');
        else if (this.waiting.size > 0) this.requestSave();
        break;
      case 'close':
      case 'UI_Close':
        this.options.onClose?.();
        break;
    }
    return true;
  }

  /** Has the editor save, and says whether it did. 'unknown' at once from one that doesn't say. */
  save(timeoutMs: number): Promise<SaveOutcome> {
    const status = this.status();
    if (status === 'clean') return Promise.resolve('saved');
    if (status === 'unknown') return Promise.resolve('unknown');
    return new Promise((resolve) => {
      const done = (outcome: SaveOutcome) => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve(outcome);
      };
      const timer = setTimeout(() => done('failed'), timeoutMs);
      this.waiting.add(done);
      // One save at a time, as an answer doesn't say which one it is for. The one that is
      // still out may have begun before the last changes: another follows it.
      if (this.askedAt !== null && Date.now() - this.askedAt < ANSWER_LOST_MS) this.changedSince = true;
      else this.requestSave();
    });
  }

  private requestSave(): void {
    this.changedSince = false;
    this.askedAt = Date.now();
    this.post('Action_Save', { DontTerminateEdit: true, DontSaveIfUnmodified: true, Notify: true });
  }

  private settle(outcome: SaveOutcome): void {
    if (outcome === 'saved') {
      this.modified = false;
      this.options.onChange?.();
    }
    for (const done of [...this.waiting]) done(outcome);
  }

  private post(MessageId: string, Values: Record<string, unknown> = {}): void {
    this.options.frame()?.postMessage(JSON.stringify({ MessageId, SendTime: Date.now(), Values }), this.options.origin);
  }
}
