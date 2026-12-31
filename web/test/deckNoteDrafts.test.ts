import { describe, expect, test } from "bun:test";

import { ApiError } from "../src/lib/apiError";
import { DeckNoteDrafts, canRetryDeckNoteDraft, isDeckNoteDraftUnsaved } from "../src/lib/deckNoteDrafts";
import type { DeckNote, DeckNoteInput } from "../src/lib/types";

const DELAY = 5;
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const autosave = () => new Promise((resolve) => setTimeout(resolve, DELAY * 4));
const note = (id = 1, content = "old"): DeckNote => ({
  id, deckId: 7, kind: "general", title: "Plan", content, deckVersion: 1, createdAt: "2026-12-01", updatedAt: "2026-12-01",
});

/** A store whose saves wait for the test to settle them, in order. */
function setup() {
  const writes: Array<{ noteId: number; input: DeckNoteInput; ok: () => Promise<unknown>; fail: (error?: unknown) => Promise<unknown> }> = [];
  const saved: DeckNote[] = [];
  const store = new DeckNoteDrafts(
    (deckId, noteId, input) =>
      new Promise((resolve, reject) => {
        writes.push({
          noteId,
          input,
          ok: () => { resolve({ ...note(noteId), ...input, deckId }); return turn(); },
          fail: (error = new ApiError(500, "Couldn't save the note.")) => { reject(error); return turn(); },
        });
      }),
    (value) => saved.push(value),
    DELAY,
  );
  const draft = (noteId = 1) => store.getSnapshot().drafts.find((entry) => entry.note.id === noteId);
  return { store, writes, saved, draft, contents: () => writes.map((write) => write.input.content) };
}

describe("deck note drafts", () => {
  test("typing saves once after a pause, and the draft stays open", async () => {
    const { store, contents, writes, draft, saved } = setup();
    store.open(note());
    store.edit(1, { content: "a" });
    store.edit(1, { content: "ab" });
    expect(writes).toHaveLength(0);
    await autosave();
    expect(contents()).toEqual(["ab"]);
    expect(draft()?.saving).toBe(true);
    await writes[0].ok();
    expect(saved.map((value) => value.content)).toEqual(["ab"]);
    expect(draft()).toMatchObject({ saving: false, savedOnce: true, failure: null });
    expect(isDeckNoteDraftUnsaved(draft()!)).toBe(false);
  });

  test("closing without changes sends nothing", () => {
    const { store, writes, draft } = setup();
    store.open(note());
    store.close(1);
    expect(draft()).toBeUndefined();
    expect(writes).toHaveLength(0);
  });

  test("closing keeps the draft until the save lands", async () => {
    const { store, writes, draft } = setup();
    store.open(note());
    store.edit(1, { content: "new" });
    store.close(1);
    expect(draft()?.draft.content).toBe("new");
    await writes[0].ok();
    expect(draft()).toBeUndefined();
    await autosave();
    expect(writes).toHaveLength(1);
  });

  test("a failed close keeps the text, and a retry finishes it", async () => {
    const { store, writes, contents, draft } = setup();
    store.open(note());
    store.edit(1, { content: "new" });
    store.close(1);
    await writes[0].fail();
    expect(draft()).toMatchObject({ draft: { content: "new" }, saving: false });
    expect(draft()?.failure).not.toBeNull();
    // Opening the note again must not go back to the saved text.
    store.open(note());
    expect(draft()?.draft.content).toBe("new");

    store.close(1);
    expect(draft()?.failure).not.toBeNull();
    await writes[1].ok();
    expect(contents()).toEqual(["new", "new"]);
    expect(draft()).toBeUndefined();
  });

  test("text typed during a save goes out afterwards, never at the same time", async () => {
    const { store, writes, contents, draft } = setup();
    store.open(note());
    store.edit(1, { content: "one" });
    store.close(1);
    store.edit(1, { content: "two" });
    store.edit(1, { content: "three" });
    store.close(1);
    expect(contents()).toEqual(["one"]);
    await writes[0].ok();
    expect(contents()).toEqual(["one", "three"]);
    expect(draft()?.draft.content).toBe("three");
    await writes[1].ok();
    expect(draft()).toBeUndefined();
  });

  test("typing after Done keeps the editor open", async () => {
    const { store, writes, draft } = setup();
    store.open(note());
    store.edit(1, { content: "one" });
    store.close(1);
    store.edit(1, { content: "two" });
    await writes[0].ok();
    expect(draft()?.draft.content).toBe("two");
    await autosave();
    await writes[1].ok();
    expect(draft()).toMatchObject({ closing: false, draft: { content: "two" } });
  });

  test("undoing back to the saved text mid-save still saves the undo", async () => {
    const { store, writes, contents } = setup();
    store.open(note());
    store.edit(1, { content: "new" });
    store.retry(1);
    store.edit(1, { content: "old" });
    await writes[0].ok();
    await autosave();
    expect(contents()).toEqual(["new", "old"]);
  });

  test("after a failure the text is sent again even when it matches the saved note", async () => {
    // The failed request may have been stored before the error.
    const { store, writes, contents } = setup();
    store.open(note());
    store.edit(1, { content: "new" });
    store.retry(1);
    await writes[0].fail();
    store.edit(1, { content: "old" });
    store.close(1);
    expect(contents()).toEqual(["new", "old"]);
  });

  test("newer text gets its own attempt when an older save fails", async () => {
    const { store, writes, contents, draft } = setup();
    store.open(note());
    store.edit(1, { content: "one" });
    store.close(1);
    store.edit(1, { content: "two" });
    store.close(1);
    await writes[0].fail();
    expect(contents()).toEqual(["one", "two"]);
    await writes[1].fail();
    expect(contents()).toEqual(["one", "two"]);
    expect(draft()?.draft.content).toBe("two");
  });

  test("text the server refused isn't sent again until it changes", async () => {
    const { store, writes, draft } = setup();
    store.open(note());
    store.edit(1, { content: "too long" });
    store.close(1);
    await writes[0].fail(new ApiError(400, "note is longer than 100000 characters"));
    expect(canRetryDeckNoteDraft(draft()!)).toBe(false);
    store.close(1);
    store.retry(1);
    expect(writes).toHaveLength(1);
    store.edit(1, { content: "short" });
    expect(canRetryDeckNoteDraft(draft()!)).toBe(true);
    store.close(1);
    await writes[1].ok();
    expect(draft()).toBeUndefined();
  });

  test("each note has its own save and its own error", async () => {
    const { store, writes, draft } = setup();
    store.open(note(1));
    store.edit(1, { content: "first" });
    store.close(1);
    store.open(note(2));
    store.edit(2, { content: "second" });
    store.close(2);
    expect(writes.map((write) => write.noteId)).toEqual([1, 2]);
    await writes[0].fail();
    expect(draft(2)?.failure).toBeNull();
    await writes[1].ok();
    expect(draft(2)).toBeUndefined();
    expect(draft(1)?.draft.content).toBe("first");
  });

  test("discarding drops the text and its pending save", async () => {
    const { store, writes, draft } = setup();
    store.open(note());
    store.edit(1, { content: "new" });
    store.discard(1);
    await autosave();
    expect(draft()).toBeUndefined();
    expect(writes).toHaveLength(0);
  });

  test("a save that lands after the data was replaced is ignored", async () => {
    const { store, writes, saved, draft } = setup();
    store.open(note());
    store.edit(1, { content: "new" });
    store.close(1);
    store.clear();
    store.open(note(1, "a different note"));
    await writes[0].ok();
    expect(saved).toHaveLength(0);
    expect(draft()).toMatchObject({ draft: { content: "a different note" }, savedOnce: false });
  });

  test("flush sends everything that's waiting", () => {
    const { store, writes } = setup();
    store.open(note(1));
    store.open(note(2));
    store.edit(1, { content: "new" });
    store.flush();
    expect(writes.map((write) => write.noteId)).toEqual([1]);
  });
});
