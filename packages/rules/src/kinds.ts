// `@bkmrk/core/kinds`, not `@bkmrk/core`: `reference.ts` imports this file, and the docs scripts run that under Node's type stripping, which the rest of core's code doesn't pass.
export { kindsOf, SHARED_KINDS, TYPE_KINDS, typesOf, type GeneralKind, type Kind } from "@bkmrk/core/kinds";
