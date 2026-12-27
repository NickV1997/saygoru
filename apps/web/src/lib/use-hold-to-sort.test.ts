import { expect, it } from "vitest";
import { orderForPointer } from "./use-hold-to-sort";

const midpoints = new Map([
  ["a", 20],
  ["b", 60],
  ["c", 100],
]);

it("moves a row to where the pointer is among the others", () => {
  expect(orderForPointer(["a", "b", "c"], "c", 5, midpoints)).toEqual(["c", "a", "b"]);
  expect(orderForPointer(["a", "b", "c"], "a", 70, midpoints)).toEqual(["b", "a", "c"]);
  expect(orderForPointer(["a", "b", "c"], "a", 500, midpoints)).toEqual(["b", "c", "a"]);
  expect(orderForPointer(["a", "b", "c"], "b", 40, midpoints)).toEqual(["a", "b", "c"]);
});
