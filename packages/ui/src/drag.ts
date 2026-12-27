import type { ListedView } from "./source.ts";

/**
 * Marks a drag as this page's; a random token for each drag follows it. A
 * drag's data reads only on drop, so targets match the type, which `types`
 * shows during the drag, and read what is dragged from `drag`.
 */
export const DRAG_TYPE = "application/x-bkmrk-drag";

export type Dragged = { kind: "bookmarks"; ids: string[]; view: ListedView } | { kind: "collection"; id: string };

const EDGE = 48;
const STEP = 24;
/** How long the edge scrolling runs after the last `dragover`, which stops while the pointer is outside the page. */
const IDLE_MS = 1_000;
/** Events the browser doesn't fire during a drag, so one of them means the drag ended. */
const AFTER_DRAG = ["pointerup", "mouseup", "keydown"] as const;
/** Keys a browser may report during a drag, which change its effect. */
const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"]);
const TEXT_INPUTS = new Set(["text", "search", "url", "email", "tel", "password", "number"]);

let drag: { what: Dragged; type: string; source: MutationObserver } | undefined;
let pointer: { x: number; y: number; at: number } | undefined;
let frame: number | undefined;

/**
 * Starts a drag of `what` from a `dragstart`. Firefox starts no drag without
 * data. `dragend` never reaches the page when the dragged element is removed,
 * so other events and the element's removal end the drag too.
 */
export function startDrag(event: DragEvent, what: Dragged, effect: "copyMove" | "move") {
  const transfer = event.dataTransfer;
  const from = event.target;
  if (transfer === null || !(from instanceof Element)) return;
  endDrag();
  const type = `${DRAG_TYPE}-${crypto.randomUUID()}`;
  transfer.effectAllowed = effect;
  transfer.setData(type, what.kind);
  const source = new MutationObserver(() => {
    if (!from.isConnected) endDrag();
  });
  source.observe(document, { childList: true, subtree: true });
  drag = { what, type, source };
  pointer = undefined;
  document.addEventListener("dragover", follow, true);
  document.addEventListener("dragenter", entered, true);
  document.addEventListener("dragend", endDrag, true);
  // After the target's own handler, which reads `drag`.
  document.addEventListener("drop", endDrag);
  for (const name of AFTER_DRAG) document.addEventListener(name, ended, true);
}

export function draggedBy(event: DragEvent): Dragged | undefined {
  return drag !== undefined && event.dataTransfer?.types.includes(drag.type) ? drag.what : undefined;
}

export function endDrag() {
  drag?.source.disconnect();
  drag = undefined;
  pointer = undefined;
  document.removeEventListener("dragover", follow, true);
  document.removeEventListener("dragenter", entered, true);
  document.removeEventListener("dragend", endDrag, true);
  document.removeEventListener("drop", endDrag);
  for (const name of AFTER_DRAG) document.removeEventListener(name, ended, true);
  if (frame !== undefined) cancelAnimationFrame(frame);
  frame = undefined;
}

function entered(event: DragEvent) {
  if (draggedBy(event) === undefined) endDrag();
}

function ended(event: Event) {
  if (event instanceof KeyboardEvent && MODIFIERS.has(event.key)) return;
  endDrag();
  if (event instanceof KeyboardEvent && event.key === "Escape") event.preventDefault();
}

function takesText(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable) || target.closest(".cm-editor") !== null) return true;
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type);
}

/**
 * Refuses drags from outside the page, such as a link or a file, which the
 * browser would otherwise open in this tab. Drop zones and text fields keep
 * their own handling.
 */
export function refuseForeignDrop(event: DragEvent) {
  if (event.defaultPrevented || draggedBy(event) !== undefined || takesText(event.target)) return;
  event.preventDefault();
  if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "none";
}

/**
 * Shows `label` and `hint` as the drag's image. The browser draws the element
 * during `dragstart`, so it can leave the page right after.
 */
export function dragImage(event: DragEvent, label: string, hint: string) {
  const transfer = event.dataTransfer;
  if (transfer === null) return;
  const image = document.createElement("div");
  Object.assign(image.style, {
    position: "fixed",
    top: "-200px",
    left: "0",
    display: "flex",
    flexDirection: "column",
    gap: "0.125rem",
    padding: "0.375rem 0.625rem",
    borderRadius: "0.375rem",
    background: "var(--accent)",
    color: "var(--on-accent)",
    font: "600 0.8125rem/1.3 system-ui, sans-serif",
    whiteSpace: "nowrap",
    pointerEvents: "none",
  });
  const count = document.createElement("span");
  count.textContent = label;
  const note = document.createElement("span");
  note.textContent = hint;
  note.style.fontWeight = "400";
  image.append(count, note);
  document.body.append(image);
  transfer.setDragImage(image, -12, -12);
  setTimeout(() => image.remove());
}

function follow(event: DragEvent) {
  pointer = { x: event.clientX, y: event.clientY, at: performance.now() };
  frame ??= requestAnimationFrame(scroll);
}

function scroll() {
  frame = undefined;
  if (pointer === undefined || performance.now() - pointer.at > IDLE_MS) return;
  for (let at = document.elementFromPoint(pointer.x, pointer.y); at !== null; at = at.parentElement) {
    if (at.scrollHeight <= at.clientHeight || !/auto|scroll/.test(getComputedStyle(at).overflowY)) continue;
    const box = at.getBoundingClientRect();
    const near = pointer.y < box.top + EDGE ? -(box.top + EDGE - pointer.y) : pointer.y > box.bottom - EDGE ? pointer.y - (box.bottom - EDGE) : 0;
    const room = near < 0 ? at.scrollTop : at.scrollHeight - at.clientHeight - at.scrollTop;
    if (near === 0 || room <= 0) continue;
    at.scrollTop += Math.sign(near) * Math.ceil((Math.min(EDGE, Math.abs(near)) / EDGE) * STEP);
    break;
  }
  frame = requestAnimationFrame(scroll);
}
