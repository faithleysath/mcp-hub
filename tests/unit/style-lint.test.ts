import { expect, it } from "vitest";
import { styleLint } from "../../scripts/lint";

it("accepts shared tokens, poster palettes and local motion adjustments", () => {
  expect(
    styleLint(
      "web/styles/base.css",
      ':root {--paper:#fff;--font-body:Arial} body::after {background:url("./ink.png")} @media (prefers-reduced-motion:reduce){*{transition:none}}',
    ),
  ).toEqual([]);
  expect(
    styleLint(
      "catalog.css",
      ".poster4 {background:#123abc} @media (width < 650px){#abc {font:600 clamp(12px, 1vw, 18px) var(--font-mono);color:var(--white);white-space:nowrap}}",
    ),
  ).toEqual([]);
  expect(
    styleLint(
      "garden.css",
      '/* color:white */ @media (width <= 760px) and (prefers-reduced-motion:reduce){.happy .heart {opacity:1;content:"#abc"}}',
    ),
  ).toEqual([]);
});

it.each([
  ["garden", 'a {font-family:"IBM Plex Mono", monospace}', "font"],
  ["consent", "a {font: 400 16px Arial;}", "font"],
  ["garden", 'body {background:url("./ink.png")}', "grain"],
  [
    "consent",
    "body {@media (prefers-reduced-motion: reduce){*, *::before {animation:none}}}",
    "motion",
  ],
  ["catalog", "@media (width <= 740px) {}", "width"],
  ["garden", "@media (width >= 760px) {}", "width"],
  ["base", "@media (max-width: 760px) {}", "width"],
  ["components", "@media (hover:hover) and (min-width:900px) {}", "width"],
  ["base", ".login {color: #abc}", "color"],
  ["catalog", ".poster5 {background: #ABCDEF80;}", "color"],
  ["garden", ":root {--foo:white}", "color"],
  ["components", ".poster1 {color: var(--white)}", "layer"],
  ["base", ".hero {display:grid}", "layer"],
  ["garden", "a {font-family:Arial,var(--font-body)}", "font"],
  ["components", "@media (width > 900px) {.detail {display:grid}}", "layer"],
  ["base", "body.space #pair {display:flex}", "layer"],
  ["base", ".consent-page .permission {display:grid}", "layer"],
])("rejects %s: %s", (file, css, error) => {
  expect(styleLint(file + ".css", css)).toContain("style-" + error);
});
