/**
 * The site header and footer around the booking pages: Bolt Group Marketing's logo
 * linking back to boltgroupmarketing.com, and its contact details. Styled by the
 * Bolt layer at the end of APP_CSS in pages.mjs. No callout band.
 */
import { readFileSync } from "node:fs";

const SITE = "https://boltgroupmarketing.com";
// The horizontal logo from the site (public/brand/bolt-group-marketing-logo-black.svg).
const LOGO = readFileSync(new URL("./bolt-logo.svg", import.meta.url), "utf8")
  .replace(/<title>[^<]*<\/title>/, "")
  .replace("<svg ", '<svg aria-hidden="true" focusable="false" ');

export function siteHeader() {
  return `<header class="bolt-head">
  <a class="bolt-logo" href="${SITE}" aria-label="Bolt Group Marketing">${LOGO}</a>
  <a class="bolt-back" href="${SITE}">Back to the site</a>
</header>`;
}

export function siteFooter() {
  return `<footer class="bolt-foot">
  <span>Bolt Group Marketing</span>
  <span>San Luis Obispo County, CA</span>
  <a href="tel:+18314282699">(831) 428-2699</a>
  <a href="mailto:cooper@boltgroupmarketing.com">cooper@boltgroupmarketing.com</a>
</footer>`;
}

export function siteCallout() { return ""; }
