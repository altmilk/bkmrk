// Reads the video a site's watch page shows for the id in its address, for when
// the page's structured data is missing, stale, or short. It uses only the DOM:
// no page scripts' variables, and nothing fetched.
import { prepareDetails, type VideoDetails } from "@bkmrk/core/details";
import { youtubeId, type ReadBudget } from "@bkmrk/core/schema-details";

/** In UTF-16 code units; `prepareDetails` caps the text further. */
const HINT_TEXT = 20_000;

/** `title` tells the video from one that another source describes. */
export interface VideoHint {
  details: VideoDetails;
  name: string;
}

/** `m.` and `music.` render no element that names the video's id. */
const YOUTUBE_WATCH_HOSTS = new Set(["youtube.com", "www.youtube.com"]);
/** YouTube's markup gives this description to a page without its own, such as a Shorts page. */
const YOUTUBE_SITE_DESCRIPTION = "Enjoy the videos and music you love, upload original content, and share it all with friends, family, and the world on YouTube.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function text(element: Element | null | undefined): string | undefined {
  const value = element?.textContent?.slice(0, HINT_TEXT).replace(/\u00a0/g, " ").trim();
  return value === undefined || value === "" ? undefined : value;
}

function line(element: Element | null | undefined): string | undefined {
  return text(element)?.replace(/\s+/g, " ");
}

/**
 * Reads a YouTube watch page from its own block for the id. The day and views
 * come from a tooltip in English ("8,598,728 views • Dec 22, 2024"). The
 * description counts only when its panel names the same title and channel. The
 * player's length isn't read, because an ad replaces it.
 */
function youtube(document: Document, id: string): VideoHint | undefined {
  const flexy = [...document.getElementsByTagName("ytd-watch-flexy")].find((element) => element.getAttribute("video-id") === id && !element.hasAttribute("hidden"));
  const block = flexy === undefined ? undefined : [...flexy.getElementsByTagName("ytd-watch-metadata")].find((element) => element.getAttribute("video-id") === id);
  if (flexy === undefined || block === undefined) return undefined;
  const name = line(block.querySelector("#title h1"));
  if (name === undefined) return undefined;
  const channel = line(block.querySelector("#owner ytd-channel-name a"));
  const tooltip = line(block.querySelector("ytd-watch-info-text #tooltip"));
  const views = tooltip === undefined ? undefined : /^([\d,]{1,20}) views\b/.exec(tooltip)?.[1];
  const day = tooltip === undefined ? undefined : /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4})\b/.exec(tooltip);
  const panel = flexy.querySelector('ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-structured-description"]');
  const sameVideo =
    panel !== null &&
    line(panel.querySelector("yt-video-title-header-view-model h2")) === name &&
    line(panel.querySelector("ytd-video-description-header-renderer ytd-channel-name #text")) === channel;
  const description = sameVideo ? text(panel.querySelector("ytd-text-inline-expander #attributed-snippet-text")) : undefined;
  const details = prepareDetails({
    type: "video",
    channel,
    ...(day !== null && day !== undefined && { published: Date.UTC(Number(day[3]), MONTHS.indexOf(day[1] as string), Number(day[2])) }),
    description,
    ...(views !== undefined && { views: Number(views.replace(/,/g, "")) }),
  });
  return details?.type === "video" ? { details, name } : undefined;
}

export function videoHint(document: Document, address: string, budget: ReadBudget): VideoHint | undefined {
  budget.check();
  let host: string;
  try {
    host = new URL(address).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const id = youtubeId(address);
  if (id === undefined || !YOUTUBE_WATCH_HOSTS.has(host)) return undefined;
  const hint = youtube(document, id);
  budget.check();
  return hint;
}

/**
 * Fills in `details` from a hint. The hint's description wins when it is
 * longer, since YouTube's microdata holds only the first 160 characters.
 * Drops a description that is only the site's own.
 */
export function withHint(details: VideoDetails, hint: VideoHint | undefined, address: string): VideoDetails {
  let video = details;
  if (video.description === YOUTUBE_SITE_DESCRIPTION && youtubeId(address) !== undefined) {
    video = { ...video };
    delete video.description;
  }
  if (hint === undefined) return video;
  const description = (hint.details.description?.length ?? 0) > (video.description?.length ?? 0) ? hint.details.description : video.description;
  return { ...hint.details, ...video, ...(description !== undefined && { description }) };
}
