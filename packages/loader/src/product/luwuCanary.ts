// Repository-owned static probe, checked against the sealed grammar authority.
// This is sample data, not a second keyword list or a parser.
const identifier = "\\b([a-zA-Z_][a-zA-Z0-9_]*)\\b";
function match(index: number, start: number, end: number) {
  const capture = Object.freeze({ start, end, length: end - start });
  return Object.freeze({ index, captureIndices: Object.freeze([capture, capture] as const) });
}

// "é" is a letter to Unicode-mode Oniguruma but not under the ASCII lexical
// policy, so the first probe matches "foo" at 5 only when the engine applies
// that policy; without it the earliest match is "true" at 9 (source 0). The
// astral emoji keeps UTF-16 offsets under test.
export const currentLuwuCanary = Object.freeze({
  sources: Object.freeze(["\\b(true)\\b", identifier, identifier] as const),
  input: "x 😀éfoo true",
  starts: Object.freeze([2, 9] as const),
  noMatchInput: "😀 ",
  expected: Object.freeze([match(1, 5, 8), match(0, 9, 13)] as const),
});
