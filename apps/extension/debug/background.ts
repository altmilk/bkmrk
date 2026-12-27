// `debug/build.ts` builds this file in place of `entrypoints/background.ts`.
import { defineBackground } from "wxt/utils/define-background";
import background from "../entrypoints/background.ts";
import { serveDebugCapture } from "./service.ts";

export default defineBackground({
  ...background,
  main() {
    background.main();
    serveDebugCapture();
  },
});
