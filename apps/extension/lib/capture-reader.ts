export const CAPTURE_READER = "bkmrkReadPage";

export type CapturePart = "text" | "details" | "posts";

/** The function `page-images.js` installs in the extension's isolated world of a page. The background calls it once to list images and once to read the ones it chose. */
export const IMAGE_READER = "bkmrkReadImages";

export const LISTED_ICONS = 16;

export interface ImageSource {
  href: string;
  credentials: "same-origin" | "omit";
}

/**
 * `list` is answered with `PageOffer`. `read` fetches the icons in order until
 * one decodes, then the `og:image`, and is answered with `PageImages`. A
 * document whose address doesn't normalize to `expected` gets no answer.
 */
export type ImageRequest =
  | {
      type: "list";
      expected: string;
      favicon?: string;
    }
  | { type: "read"; expected: string; icons: ImageSource[]; image?: ImageSource; redirects: boolean };

/** Icons are listed best first. */
export interface PageOffer {
  address: string;
  icons: ImageSource[];
  image?: ImageSource;
  /** The page has a password field, shown or not, or the focused field holds text, so a picture of it could show what someone typed. */
  sensitive: boolean;
}

export interface PageImages {
  address: string;
  icon?: string;
  image?: string;
}
