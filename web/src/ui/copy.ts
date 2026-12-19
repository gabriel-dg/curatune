// Copy buttons for the chat's messages.

import { h } from "./dom";
import { icon } from "./icons";

const FEEDBACK_MS = 1500;

/** For pages without the Clipboard API (plain http) or when it refuses: copy from a selected, hidden textarea. */
function copyBySelection(text: string): boolean {
  // Read-only, so phones do not open the keyboard.
  const area = h("textarea", { class: "visually-hidden", attrs: { readonly: "", "aria-hidden": "true" } });
  area.value = text;
  document.body.append(area);
  try {
    area.focus({ preventScroll: true });
    area.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/** Call it directly from a click: Safari only allows copying during the user's gesture. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyBySelection(text);
  }
}

/** Copies `text` and says "Copied" for a moment; when copying is not possible, nothing changes. */
export function copyButton(text: string, label: string): HTMLButtonElement {
  const button = h("button", { class: "ghost tiny", attrs: { type: "button", title: "Copy", "aria-label": label } }, [icon("copy", 14)]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener("click", async () => {
    if (!(await copyText(text))) return;
    clearTimeout(timer);
    button.setAttribute("aria-label", "Copied");
    button.replaceChildren(icon("check", 14), "Copied");
    timer = setTimeout(() => {
      button.setAttribute("aria-label", label);
      button.replaceChildren(icon("copy", 14));
    }, FEEDBACK_MS);
  });
  return button;
}
