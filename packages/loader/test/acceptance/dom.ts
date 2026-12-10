// happy-dom, HL's test-only DOM, for the lines marked dom.
import { Window } from "happy-dom";

const NAMES = [
  "window", "document", "navigator", "Node", "Element", "HTMLElement", "HTMLDivElement", "HTMLStyleElement", "Text", "Comment", "DocumentFragment",
  "ShadowRoot", "CSSStyleSheet", "MutationObserver", "ResizeObserver", "IntersectionObserver", "getComputedStyle", "getSelection", "Selection", "Range",
  "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "DOMRect", "Event", "CustomEvent", "UIEvent", "KeyboardEvent", "MouseEvent",
  "InputEvent", "FocusEvent", "CompositionEvent", "ClipboardEvent", "DragEvent", "EventTarget",
];

export function installDom(url = "https://hl-acceptance.test/app/"): Window {
  const win = new Window({ url, width: 1024, height: 768 });
  const g = globalThis as Record<string, unknown>;
  for (const name of NAMES) {
    const value = (win as unknown as Record<string, unknown>)[name];
    if (value === undefined) continue;
    const bound = typeof value === "function" && /^[a-z]/.test(name) ? (value as Function).bind(win) : value;
    Object.defineProperty(g, name, { value: bound, configurable: true, writable: true });
  }
  return win;
}
