import { browser } from "wxt/browser";
import { RULE_DATA, type DataType } from "./data-types.ts";
import type { RuleStop } from "./protocol.ts";

/**
 * Whether the user consented in Firefox to sending the data a feature sends.
 * `unavailable`: this Firefox has no such consent, so bkmrk can't ask. Always
 * `given` in Chrome, which has none either and where the feature's own switch
 * decides.
 */
export type DataConsent = "given" | "missing" | "unavailable";

export const NO_CONSENT: RuleStop = { reason: "consent", message: "Firefox needs your consent before this rule can send data" };

/** `held` is `data_collection` from `permissions.getAll()`. */
export function consentIn(held: readonly string[] | undefined, types: readonly DataType[]): DataConsent {
  if (held === undefined) return "unavailable";
  return types.every((type) => held.includes(type)) ? "given" : "missing";
}

/**
 * Reads `permissions.getAll()`, because `permissions.contains()` answers true
 * for data types while the browser's consent is turned off.
 */
export async function dataConsent(types: readonly DataType[]): Promise<DataConsent> {
  if (!import.meta.env.FIREFOX) return "given";
  const held = (await browser.permissions.getAll()) as { data_collection?: string[] };
  return consentIn(held.data_collection, types);
}

/** Every request that carries data from the library passes this first. */
export async function maySend(types: readonly DataType[]): Promise<boolean> {
  try {
    return (await dataConsent(types)) === "given";
  } catch (error) {
    console.error("reading the data consent failed:", error);
    return false;
  }
}

/** Why a rule with `permissions` may not run now, or `undefined`. */
export async function consentRefusal(permissions: readonly string[]): Promise<RuleStop | undefined> {
  return !permissions.includes("network") || (await maySend(RULE_DATA)) ? undefined : NO_CONSENT;
}

/** Adds the data types to a `permissions.request` in Firefox, which then asks for both in one prompt that grants all or nothing. Chrome rejects the key. */
export function withData<A extends object>(access: A, types: readonly DataType[]): A {
  return import.meta.env.FIREFOX ? { ...access, data_collection: [...types] } : access;
}
