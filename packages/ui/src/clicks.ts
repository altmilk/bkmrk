let repeatingKey = false;

if (typeof window !== "undefined") {
  // Capture listeners on the window see each key before any page handler or the button's own click.
  window.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") repeatingKey = event.repeat;
  }, { capture: true });
  window.addEventListener("keyup", (event) => {
    if (event.key === "Enter" || event.key === " ") repeatingKey = false;
  }, { capture: true });
  window.addEventListener("blur", () => (repeatingKey = false));
}

/**
 * Whether a click is a later click of a double or triple click, or comes from Enter or Space held down. Ignore such a
 * click: the first click's action can move another control under the pointer or change what the focused button does.
 */
export function repeatedClick(event: MouseEvent): boolean {
  return event.detail > 1 || (event.detail === 0 && repeatingKey);
}
