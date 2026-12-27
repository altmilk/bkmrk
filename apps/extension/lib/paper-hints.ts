// Reads what a site's rendered paper page shows for the work its address
// names, for when the meta elements leave it out. A hint reads the DOM only:
// no page script's variables, and nothing fetched.
import { prepareDetails, type PaperDetails } from "@bkmrk/core/details";
import { arxivAbsId } from "@bkmrk/core/paper";
import type { ReadBudget } from "@bkmrk/core/schema-details";

const HINT_TEXT = 20_000;
/** What MathJax draws in place of a formula's source, and other elements whose text isn't the abstract's. */
const NOT_TEXT = new Set(["script", "style", "mjx-container", "mjx-assistive-mml"]);

/** `arxiv` is the id the page names as its own. */
export interface PaperHint {
  arxiv: string;
  abstract?: string;
}

function shownText(element: Element): string {
  let text = "";
  const pending: Node[] = [...element.childNodes].reverse();
  while (pending.length > 0 && text.length < HINT_TEXT) {
    const node = pending.pop() as Node;
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
    else if (node.nodeType === Node.ELEMENT_NODE) {
      const child = node as Element;
      if (NOT_TEXT.has(child.localName) || child.classList.contains("descriptor")) continue;
      for (let i = child.childNodes.length - 1; i >= 0; i--) pending.push(child.childNodes[i] as Node);
    }
  }
  return text.slice(0, HINT_TEXT).replace(/\s+/g, " ").trim();
}

export function paperHint(document: Document, address: string, budget: ReadBudget): PaperHint | undefined {
  budget.check();
  const id = arxivAbsId(address);
  if (id === undefined) return undefined;
  const block = document.getElementById("abs");
  if (block === null) return undefined;
  const cited = [...block.querySelectorAll(".arxivid a[href]")].some((link) => {
    try {
      return arxivAbsId(new URL(link.getAttribute("href") ?? "", address).href) === id;
    } catch {
      return false;
    }
  });
  if (!cited) return undefined;
  const quote = block.querySelector("blockquote.abstract");
  const abstract = quote === null ? "" : shownText(quote);
  budget.check();
  return { arxiv: id, ...(abstract !== "" && { abstract }) };
}

export function withPaperHint(paper: PaperDetails, hint: PaperHint | undefined): PaperDetails {
  if (hint?.abstract === undefined || paper.abstract !== undefined || paper.arxiv !== hint.arxiv) return paper;
  const joined = prepareDetails({ ...paper, abstract: hint.abstract });
  return joined?.type === "paper" ? joined : paper;
}
