import { describe, it, expect } from "vitest";
import { findPossibleDuplicates } from "@/lib/registration-duplicates";

const p = (id: string, first: string, last: string, email: string | null = null) => ({
  id,
  firstName: first,
  lastName: last,
  email,
});

describe("findPossibleDuplicates", () => {
  it("matches the same name ignoring case and extra spaces", () => {
    const m = findPossibleDuplicates(p("new", "mark", " donnachie "), [
      p("a", "Mark", "Donnachie"),
      p("b", "Pete", "Hamill"),
    ]);
    expect(m).toEqual([{ id: "a", reason: "same name" }]);
  });

  it("matches the same email even with a different name", () => {
    const m = findPossibleDuplicates(p("new", "Marky", "D", "Mark@Example.com"), [
      p("a", "Mark", "Donnachie", "mark@example.com"),
    ]);
    expect(m).toEqual([{ id: "a", reason: "same email" }]);
  });

  it("reports both reasons when name and email match", () => {
    const m = findPossibleDuplicates(p("new", "Mark", "Donnachie", "m@x.com"), [
      p("a", "Mark", "Donnachie", "m@x.com"),
    ]);
    expect(m).toEqual([{ id: "a", reason: "same name and same email" }]);
  });

  it("never matches blank emails to each other", () => {
    const m = findPossibleDuplicates(p("new", "A", "B", ""), [p("a", "C", "D", null), p("b", "E", "F", "")]);
    expect(m).toEqual([]);
  });

  it("doesn't match the candidate against itself", () => {
    const self = p("new", "Mark", "Donnachie");
    expect(findPossibleDuplicates(self, [self])).toEqual([]);
  });

  it("finds several matches, including another pending registration", () => {
    const m = findPossibleDuplicates(p("new", "Mark", "Donnachie"), [
      p("a", "Mark", "Donnachie"),
      p("b", "MARK", "DONNACHIE"),
    ]);
    expect(m.map((x) => x.id)).toEqual(["a", "b"]);
  });
});
