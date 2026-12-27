// A classic script in every page's head, so the first paint has the chosen theme.
import { followTheme } from "../lib/theme.ts";

export default defineUnlistedScript(() => followTheme());
