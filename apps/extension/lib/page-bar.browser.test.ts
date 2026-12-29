import { afterEach, expect, test } from "vitest";
import { collectingStatus, PageBar, pickingStatus, SAVING, statusText } from "./page-bar.ts";

const bars: PageBar[] = [];
const added: Element[] = [];

afterEach(() => {
  for (const bar of bars.splice(0)) bar.remove();
  for (const element of added.splice(0)) element.remove();
});

function shown(): PageBar {
  const bar = new PageBar();
  bars.push(bar);
  bar.status = collectingStatus(87, "running");
  return bar;
}

function pageStyle(css: string): void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  added.push(style);
}

const lineOf = (bar: PageBar) => bar.root.querySelector(".bar") as HTMLElement;

function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((value) => {
      const c = Number(value) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

test("each state's words", () => {
  const said = (status: ReturnType<typeof pickingStatus>) => {
    const bar = shown();
    bar.status = status;
    expect(lineOf(bar).textContent).toBe(statusText(status));
    return statusText(status);
  };
  expect(said(collectingStatus(87, "running"))).toBe("bkmrk · collecting posts · 87");
  expect(said(collectingStatus(1234, "paused"))).toBe("bkmrk · paused · 1,234");
  expect(said(collectingStatus(2000, "stopped"))).toBe("bkmrk · stopped · 2,000 · click the toolbar button to save");
  expect(said(pickingStatus(undefined, false))).toBe("bkmrk · click a post · Esc to cancel");
  expect(said(pickingStatus({ posts: 8, wider: true }, false))).toBe("bkmrk · 8 selected · click the toolbar button to save");
  expect(said(pickingStatus({ posts: 8, wider: false }, false))).toBe("bkmrk · 8 selected · click the toolbar button to save");
  expect(said(pickingStatus({ posts: 0, wider: true }, false))).toBe("bkmrk · 0 selected · click the toolbar button to try Bigger");
  expect(said(pickingStatus({ posts: 0, wider: false }, false))).toBe("bkmrk · 0 selected · click another post");
  expect(said(pickingStatus({ posts: 8, wider: true }, true))).toBe("bkmrk · bkmrk can't pick posts inside a frame");
  expect(said(pickingStatus(undefined, false, true))).toBe("bkmrk · no other posts like that; click inside a post");
  expect(said(SAVING)).toBe("bkmrk · saving posts");
});

test("the line sits in a closed shadow root as a polite live region, with nothing to focus or click and nothing to load", () => {
  const bar = shown();
  bar.status = pickingStatus(undefined, false);
  expect(bar.host.shadowRoot).toBeNull();
  expect(bar.root.mode).toBe("closed");
  expect(lineOf(bar).getAttribute("role")).toBe("status");
  const elements = [...bar.root.querySelectorAll("*")];
  expect(elements.length).toBeGreaterThan(5);
  for (const element of elements) {
    expect((element as HTMLElement | SVGElement).tabIndex).toBeLessThan(0);
    expect(element.matches("a, area, button, input, select, textarea, iframe, object, embed, img, image, link, use, [tabindex], [contenteditable], [href], [src], [onclick]")).toBe(false);
    expect(getComputedStyle(element).pointerEvents).toBe("none");
  }
  expect(getComputedStyle(bar.host).pointerEvents).toBe("none");
  const css = [...bar.root.querySelectorAll("style")].map((style) => style.textContent).join("");
  expect(css).not.toMatch(/@import|@font-face|url\(/);
  expect(bar.root.adoptedStyleSheets).toEqual([]);
});

test("the pointer passes through the line to the page", () => {
  const under = document.createElement("div");
  under.style.cssText = "position: fixed; inset: 0; background: #fff;";
  document.body.append(under);
  added.push(under);
  const bar = shown();
  const rect = lineOf(bar).getBoundingClientRect();
  expect(rect.height).toBe(40);
  expect(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)).toBe(under);
});

test("the line's text is readable against its own background", () => {
  const bar = shown();
  const line = lineOf(bar);
  const background = getComputedStyle(line).backgroundColor;
  for (const element of [line, ...line.querySelectorAll("span")]) expect(contrast(getComputedStyle(element).color, background)).toBeGreaterThanOrEqual(4.5);
});

test("a hostile page's style sheet can't hide, move, or restyle the line through its host or reach inside it", async () => {
  const bar = shown();
  const line = lineOf(bar);
  const names = ["display", "visibility", "opacity", "color", "backgroundColor", "fontFamily", "fontSize", "transform", "filter", "clipPath"] as const;
  const styleOf = () => Object.fromEntries(names.map((name) => [name, getComputedStyle(line)[name]]));
  const before = { rect: JSON.stringify(line.getBoundingClientRect()), style: styleOf() };
  pageStyle(`
    @font-face { font-family: "system-ui"; src: url("/page-bar-probe.woff2"); }
    @font-face { font-family: "sans-serif"; src: url("/page-bar-probe.woff2"); }
    @font-face { font-family: system-ui; src: url("/page-bar-probe.woff2"); }
    @font-face { font-family: sans-serif; src: url("/page-bar-probe.woff2"); }
    body *, html > *, :root > div, div[style] {
      all: unset !important; display: none !important; visibility: hidden !important; opacity: 0 !important;
      position: absolute !important; top: -9999px !important; transform: scale(0) !important; z-index: -1 !important;
      font-family: "system-ui" !important; color: transparent !important; filter: blur(9px) !important; clip-path: inset(50%) !important;
    }
    :host, ::slotted(*), *::part(bar) { display: none !important; }
  `);
  // A control: the page's own font face does load and shows in its resource timing.
  pageStyle(`@font-face { font-family: "page-bar-control"; src: url("/page-bar-control.woff2"); }`);
  await document.fonts.load('16px "page-bar-control"').catch(() => undefined);
  bar.show();
  await document.fonts.ready;
  await expect.poll(() => performance.getEntriesByType("resource").filter((entry) => entry.name.includes("page-bar-control")).length).toBe(1);
  expect(JSON.stringify(line.getBoundingClientRect())).toBe(before.rect);
  expect(styleOf()).toEqual(before.style);
  expect(before.style["fontFamily"]).toBe("system-ui, sans-serif");
  const host = getComputedStyle(bar.host);
  expect([host.display, host.visibility, host.opacity, host.position, host.zIndex, host.transform]).toEqual(["block", "visible", "1", "fixed", "2147483647", "none"]);
  expect(performance.getEntriesByType("resource").filter((entry) => entry.name.includes("page-bar-probe"))).toEqual([]);
});

test("a page that removes the line gets it back on the next change", () => {
  const bar = shown();
  bar.host.remove();
  bar.show();
  expect(bar.host.isConnected).toBe(true);
  expect(lineOf(bar).getBoundingClientRect().height).toBe(40);
});
