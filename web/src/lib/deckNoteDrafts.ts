import { sameDeckNoteInput } from "./deckNotes";
import { isRetryableError } from "./queryClient";
import type { DeckNote, DeckNoteInput } from "./types";

export const DECK_NOTE_AUTOSAVE_DELAY_MS = 700;

export type DeckNoteDraft = {
  /** The note as opened, or as the server last returned it. */
  readonly note: DeckNote;
  readonly draft: DeckNoteInput;
  /** What the server last accepted. */
  readonly accepted: DeckNoteInput;
  /** The user is done with it, so it goes away once it's saved. */
  readonly closing: boolean;
  readonly saving: boolean;
  /** The last save's error and the text it was for. Kept while a retry runs. */
  readonly failure: { readonly error: unknown; readonly draft: DeckNoteInput } | null;
  readonly savedOnce: boolean;
};

export type DeckNoteDraftsSnapshot = {
  readonly drafts: readonly DeckNoteDraft[];
  /** The deck whose notes are on screen, if any. */
  readonly shownDeckId: number | null;
};

type Entry = { state: DeckNoteDraft; timer: ReturnType<typeof setTimeout> | null; running: boolean };

/** A failed save may still have reached the server, so its text is always sent again. */
export function isDeckNoteDraftUnsaved(draft: DeckNoteDraft): boolean {
  return draft.saving || draft.failure !== null || !sameDeckNoteInput(draft.accepted, draft.draft);
}

/** False when the server refused exactly this text, such as a note that's too long. */
export function canRetryDeckNoteDraft({ failure, draft }: DeckNoteDraft): boolean {
  return failure === null || isRetryableError(failure.error) || !sameDeckNoteInput(failure.draft, draft);
}

/**
 * Text being typed into deck notes. It lives outside the notes panel so that
 * a failed save never loses it: a draft leaves only when the server has
 * accepted its newest text, or the user discards it.
 */
export class DeckNoteDrafts {
  private readonly entries = new Map<number, Entry>();
  private readonly listeners = new Set<() => void>();
  private snapshot: DeckNoteDraftsSnapshot = { drafts: [], shownDeckId: null };

  constructor(
    private readonly save: (deckId: number, noteId: number, input: DeckNoteInput) => Promise<DeckNote>,
    /** Runs before a saved draft goes away, so the note never flashes its old text. */
    private readonly onSaved: (note: DeckNote) => void,
    private readonly autosaveDelay = DECK_NOTE_AUTOSAVE_DELAY_MS,
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly getSnapshot = () => this.snapshot;

  /** Marks a deck's notes as on screen until the returned function runs. */
  showDeck(deckId: number): () => void {
    this.publish(deckId);
    return () => {
      if (this.snapshot.shownDeckId === deckId) this.publish(null);
    };
  }

  /** Starts editing a note, or carries on with the text it already has. */
  open(note: DeckNote) {
    const entry = this.entries.get(note.id);
    if (entry) {
      this.update(entry, { closing: false });
      return;
    }
    const input: DeckNoteInput = { kind: note.kind, title: note.title, content: note.content };
    this.entries.set(note.id, {
      state: { note, draft: input, accepted: input, closing: false, saving: false, failure: null, savedOnce: false },
      timer: null,
      running: false,
    });
    this.publish();
  }

  edit(noteId: number, patch: Partial<DeckNoteInput>) {
    const entry = this.entries.get(noteId);
    if (!entry) return;
    this.update(entry, { draft: { ...entry.state.draft, ...patch }, closing: false });
    this.cancelTimer(entry);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.drain(entry);
    }, this.autosaveDelay);
  }

  /** Saves now, and drops the draft once that succeeds. */
  close(noteId: number) {
    const entry = this.entries.get(noteId);
    if (!entry) return;
    this.update(entry, { closing: true });
    this.cancelTimer(entry);
    void this.drain(entry);
  }

  retry(noteId: number) {
    const entry = this.entries.get(noteId);
    if (!entry) return;
    this.cancelTimer(entry);
    void this.drain(entry);
  }

  /** Saves everything still unsaved, without waiting for the autosave delay. */
  flush() {
    for (const noteId of [...this.entries.keys()]) this.retry(noteId);
  }

  /** Throws away what was typed. */
  discard(noteId: number) {
    const entry = this.entries.get(noteId);
    if (entry) this.remove(entry);
  }

  /** Drops every draft, for when the notes they belong to have been replaced. */
  clear() {
    for (const entry of this.entries.values()) this.cancelTimer(entry);
    this.entries.clear();
    this.publish();
  }

  /** One save at a time per note, always of the newest text. */
  private async drain(entry: Entry) {
    if (entry.running) return;
    entry.running = true;
    try {
      while (this.isCurrent(entry) && entry.timer === null) {
        const { note, draft } = entry.state;
        if (!isDeckNoteDraftUnsaved(entry.state)) {
          if (entry.state.closing) this.remove(entry);
          return;
        }
        if (!canRetryDeckNoteDraft(entry.state)) return;
        this.update(entry, { saving: true });
        try {
          const saved = await this.save(note.deckId, note.id, draft);
          if (!this.isCurrent(entry)) return;
          this.onSaved(saved);
          this.update(entry, { note: saved, accepted: draft, saving: false, failure: null, savedOnce: true });
        } catch (error) {
          if (!this.isCurrent(entry)) return;
          this.update(entry, { saving: false, failure: { error, draft } });
          // Newer text gets its own attempt; the same text waits for a retry.
          if (sameDeckNoteInput(entry.state.draft, draft)) return;
        }
      }
    } finally {
      entry.running = false;
    }
  }

  private isCurrent(entry: Entry) {
    return this.entries.get(entry.state.note.id) === entry;
  }

  private cancelTimer(entry: Entry) {
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
  }

  private update(entry: Entry, patch: Partial<DeckNoteDraft>) {
    entry.state = { ...entry.state, ...patch };
    this.publish();
  }

  private remove(entry: Entry) {
    this.cancelTimer(entry);
    this.entries.delete(entry.state.note.id);
    this.publish();
  }

  private publish(shownDeckId = this.snapshot.shownDeckId) {
    this.snapshot = { drafts: [...this.entries.values()].map((entry) => entry.state), shownDeckId };
    for (const listener of this.listeners) listener();
  }
}
