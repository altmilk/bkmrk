// Injected into the top frame of the tab the user saves. It only installs
// `CAPTURE_READER`, which the background's next injections call with the saved
// page's address. A second injection keeps the reader already installed.
import { CAPTURE_READER, type CapturePart } from "../lib/capture-reader.ts";
import { readCapture, type CaptureState } from "../lib/capture-read.ts";

export default defineUnlistedScript(() => {
  if (Object.getOwnPropertyDescriptor(globalThis, CAPTURE_READER) !== undefined) return;
  // Installing reads nothing, in case the tab navigated to another page before the capture ran.
  const state: CaptureState = { article: false, taken: undefined, asked: undefined };
  const reader = (expected: string, part: CapturePart, pattern: unknown) => readCapture(document, state, expected, part, pattern);
  Object.defineProperty(globalThis, CAPTURE_READER, { value: reader, configurable: true });
});
