// @vitest-environment jsdom
import type { Bot } from "@saygoru/contracts";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetHatching } from "./hatching-bots";
import { useNewBots } from "./use-new-bots";

const bot = (id: string, createdAt = new Date().toISOString()) =>
  ({ id, name: id, color: "#ff7b08", createdAt }) as unknown as Bot;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Minimal renderHook: re-renders the hook with new props and exposes its latest result. */
function renderHook<P, R>(hook: (props: P) => R, { initialProps }: { initialProps: P }) {
  const result = { current: undefined as R };
  const root = createRoot(document.createElement("div"));
  const Probe = (props: { value: P }) => {
    result.current = hook(props.value);
    return null;
  };
  const rerender = (props: P) => act(() => root.render(createElement(Probe, { value: props })));
  rerender(initialProps);
  return { result, rerender };
}

function setup(initial: { bots: Bot[]; ready?: boolean; space?: string; archived?: Bot[] }) {
  return renderHook(
    (props: { bots: Bot[]; ready: boolean; space: string; archived: Bot[] }) =>
      useNewBots(props.bots, props.ready, props.space, props.archived),
    {
      initialProps: {
        bots: initial.bots,
        ready: initial.ready ?? true,
        space: initial.space ?? "s1",
        archived: initial.archived ?? [],
      },
    },
  );
}

afterEach(() => {
  act(() => resetHatching());
  vi.useRealTimers();
});

describe("useNewBots", () => {
  it("welcomes a bot created after the roster loaded", () => {
    const view = setup({ bots: [bot("a")] });
    expect(view.result.current.newborn).toBeNull();
    view.rerender({ bots: [bot("a"), bot("nova")], ready: true, space: "s1", archived: [] });
    expect(view.result.current.newborn?.id).toBe("nova");
    act(() => view.result.current.dismiss());
    expect(view.result.current.newborn).toBeNull();
  });

  it("does not treat the first load, a space switch or an unarchive as a birth", () => {
    const view = setup({ bots: [], ready: false });
    view.rerender({ bots: [bot("a"), bot("b")], ready: true, space: "s1", archived: [bot("old")] });
    expect(view.result.current.newborn).toBeNull();
    view.rerender({ bots: [bot("x")], ready: true, space: "s2", archived: [bot("old")] });
    expect(view.result.current.newborn).toBeNull();
    view.rerender({ bots: [bot("x"), bot("old")], ready: true, space: "s2", archived: [] });
    expect(view.result.current.newborn).toBeNull();
  });

  it("ignores a long-existing bot that appears in the list", () => {
    const view = setup({ bots: [] });
    view.rerender({
      bots: [bot("veteran", "2026-01-01T00:00:00.000Z")],
      ready: true,
      space: "s1",
      archived: [],
    });
    expect(view.result.current.newborn).toBeNull();
  });

  it("queues several newborns one after another", () => {
    const view = setup({ bots: [] });
    view.rerender({ bots: [bot("one"), bot("two")], ready: true, space: "s1", archived: [] });
    expect(view.result.current.newborn?.id).toBe("one");
    act(() => view.result.current.dismiss());
    expect(view.result.current.newborn?.id).toBe("two");
  });
});
