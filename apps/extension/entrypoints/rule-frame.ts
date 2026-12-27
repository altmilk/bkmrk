// The script of `RULE_FRAME_PAGE`, which Firefox's background embeds with
// `sandbox="allow-scripts"`. The page has an opaque origin, no extension APIs,
// and no network access, and its workers inherit that. It runs no rule code
// itself. A module script can't load in an opaque origin, so this is a classic
// script.
import { serveRuleFrame } from "../lib/rule-frame-server.ts";

export default defineUnlistedScript({
  include: ["firefox"],
  main: serveRuleFrame,
});
