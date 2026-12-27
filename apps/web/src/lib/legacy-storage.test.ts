import { describe, expect, it } from "vitest";
import { moveLegacyStorage } from "./legacy-storage";

function memoryStorage(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
  };
}

describe("moveLegacyStorage", () => {
  it("moves old-name keys to the saygoru names without overwriting newer values", () => {
    const storage = memoryStorage({
      "office:space-id": "space-1",
      "office.composerDraft.chat-1": "hello",
      "office.uiLocale": "de",
      "saygoru.uiLocale": "fr",
      officeish: "kept",
      other: "kept",
    });
    expect(moveLegacyStorage(storage)).toBe(3);
    expect(storage.getItem("saygoru:space-id")).toBe("space-1");
    expect(storage.getItem("saygoru.composerDraft.chat-1")).toBe("hello");
    expect(storage.getItem("saygoru.uiLocale")).toBe("fr");
    expect(storage.getItem("office:space-id")).toBeNull();
    expect(storage.getItem("officeish")).toBe("kept");
    expect(storage.getItem("other")).toBe("kept");
  });
});
