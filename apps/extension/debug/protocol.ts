/** A string every file of the debug build holds and no file of the store build does. */
export const DEBUG_MARKER = "bkmrk-debug-capture";

export const DEBUG_PORT = `${DEBUG_MARKER}:jobs`;

export const DEBUG_CHANNEL = `${DEBUG_MARKER}:status`;

export const DEBUG_READER = `${DEBUG_MARKER}:reader`;

export const HTML_LIMIT_BYTES = 8 * 1024 * 1024;

export const CAPTURE_FORMAT = "bkmrk-debug-capture";

export interface DebugJob {
  trigger: "save" | "update";
  tab: number;
  id: string;
  outcome: string;
}

export interface TraceLine {
  reader: string;
  verdict: "accepted" | "rejected" | "skipped" | "error";
  reason: string;
}

export interface PageRead {
  address: string;
  title: string;
  html: {
    content: string;
    /** UTF-8 bytes of `content`. */
    bytes: number;
    /** UTF-16 code units of the whole serialization, before any cut. */
    length: number;
    truncated: boolean;
    shadowRoots: number;
    serializer: "getHTML" | "XMLSerializer";
  };
  text: string;
  article: boolean;
  details?: unknown;
  unrecognized: boolean;
  posts: unknown[];
  repeated: boolean;
  trace: TraceLine[];
}

export interface DebugStatus {
  state: "capturing" | "sent" | "failed";
  /** When the capture started, in milliseconds since the Unix epoch. */
  at: number;
  address?: string;
  message: string;
  document: boolean;
}
