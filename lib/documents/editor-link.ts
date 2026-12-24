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
  private waiting: ((outcome: SaveOutcome) => void) | null = null;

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
        // Nothing to save is an answer, too.
        if (values.success !== true && values.result !== 'unmodified') this.settle('failed');
        else if (this.waiting && this.changedSince) this.requestSave();
        else if (!this.changedSince) this.settle('saved');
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
    this.settle('failed');
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle('failed'), timeoutMs);
      this.waiting = (outcome) => {
        clearTimeout(timer);
        this.waiting = null;
        resolve(outcome);
      };
      this.requestSave();
    });
  }

  private requestSave(): void {
    this.changedSince = false;
    this.post('Action_Save', { DontTerminateEdit: true, DontSaveIfUnmodified: true, Notify: true });
  }

  private settle(outcome: SaveOutcome): void {
    if (outcome === 'saved') {
      this.modified = false;
      this.options.onChange?.();
    }
    this.waiting?.(outcome);
  }

  private post(MessageId: string, Values: Record<string, unknown> = {}): void {
    this.options.frame()?.postMessage(JSON.stringify({ MessageId, SendTime: Date.now(), Values }), this.options.origin);
  }
}
