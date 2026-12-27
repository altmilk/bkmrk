import type { Locator, Page } from "@playwright/test";

export type Pill = "Runs" | "Repeats" | "On" | "Network";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const pill = (page: Page, name: Pill): Locator => page.getByRole("group", { name: "Settings" }).getByRole("button", { name: new RegExp(`^${name} `) });

export const pillMenu = (page: Page, name: Pill): Locator => page.getByRole("menu", { name: new RegExp(`^${name}( · |$)`) });

export const pillOption = (page: Page, name: Pill, option: string): Locator => pillMenu(page, name).getByRole("menuitemradio", { name: new RegExp(`^${escaped(option)}( [\\d,]+)?$`) });

export async function choose(page: Page, name: Pill, option: string): Promise<void> {
  await pill(page, name).click();
  await pillOption(page, name, option).click();
}

export const onSwitch = (page: Page): Locator => page.getByRole("switch", { name: "On", exact: true });

export const ruleStatus = (page: Page): Locator => page.locator(".bar .status");

export const applyButton = (page: Page): Locator => page.getByRole("button", { name: /^Apply( to [\d,]+)?$/ });

export async function more(page: Page, label: "Rename" | "Duplicate" | "Export" | "Write with AI" | "Rule API" | "Delete"): Promise<void> {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: label }).click();
}

export const headline = (page: Page): Locator => page.getByRole("region", { name: "Test results" }).locator(".headline strong");
