/**
 * The store build's `extension_pages` policy with the collector's origin added
 * to `connect-src`, which otherwise blocks IP addresses and local names. For
 * Firefox it drops `upgrade-insecure-requests`, which would turn a post to an
 * http collector on another host into https.
 */
export function debugPolicy(policy: string, collector: string, browser: "chrome" | "firefox"): string {
  const connect = /(^|;)(\s*connect-src [^;]*)(;?)/;
  if (!connect.test(policy)) throw new Error("the manifest's policy has no connect-src");
  let next = policy;
  if (collector !== "") {
    if (!URL.canParse(collector) || !/^https?:$/.test(new URL(collector).protocol)) throw new Error(`the collector isn't an http address: ${collector}`);
    const origin = new URL(collector).origin;
    next = next.replace(connect, (_, start: string, directive: string, end: string) => `${start}${directive} ${origin}${end}`);
  }
  if (browser === "firefox") {
    if (!next.includes("upgrade-insecure-requests;")) throw new Error("the Firefox manifest's policy has no upgrade-insecure-requests");
    next = next.replace(/\s*upgrade-insecure-requests;/, "");
  }
  return next;
}
