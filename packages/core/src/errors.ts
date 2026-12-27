export type OpErrorCode =
  | "invalid"
  | "not-found"
  | "exists"
  | "deleted"
  | "not-deleted"
  | "cycle"
  | "too-deep"
  /** A log entry uses a format this version doesn't read. */
  | "unsupported"
  /** A log entry has the stamp of a different entry, in the same batch or in the log. */
  | "conflict"
  /** A log entry's stamp is more than `MAX_AHEAD_MS` ahead of this device's wall clock. */
  | "ahead";

export class OpError extends Error {
  override name = "OpError";

  constructor(
    readonly code: OpErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export class ClockError extends Error {
  override name = "ClockError";
}
