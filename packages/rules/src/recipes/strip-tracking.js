// Query parameters to remove from addresses, by name.
const TRACKING = ["fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "mc_cid", "mc_eid", "igshid", "_hsenc", "_hsmi", "mkt_tok"];
// Also removes parameters whose names start with one of these.
const PREFIXES = ["utm_"];

export default (bookmark) => {
  if (bookmark.search === "") return;
  const pairs = bookmark.search.slice(1).split("&");
  const removed = pairs.filter((pair) => isTracking(nameOf(pair)));
  if (removed.length === 0) return;
  // Some servers also split parameters at ";", so a parameter to remove that holds one may hide another: such an address stays as it is.
  if (removed.some((pair) => pair.includes(";"))) return;
  const kept = pairs.filter((pair) => pair !== "" && !isTracking(nameOf(pair)));
  // Everything before the query, sign-in name and port included.
  const start = bookmark.address.slice(0, bookmark.address.indexOf("?"));
  return { address: start + (kept.length > 0 ? "?" + kept.join("&") : "") + bookmark.hash };
};

function isTracking(name) {
  return TRACKING.includes(name) || PREFIXES.some((prefix) => name.startsWith(prefix));
}

// A parameter's name, decoded and lowercase; the address keeps each parameter it doesn't remove as written.
function nameOf(pair) {
  const raw = pair.split("=")[0].replaceAll("+", " ");
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}
