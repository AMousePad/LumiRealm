import { describe, expect, test } from "bun:test";
import {
  rewriteClassValue,
  rewriteHtmlClasses,
  rewriteCss,
  splitAndRewriteBgBundle,
} from "../../../src/core/mappers/html-classes.js";
import { BG_CSS_SCOPE } from "../../../src/bghtml/mount.js";

describe("rewriteClassValue", () => {
  test("prefixes simple class", () => {
    expect(rewriteClassValue("foo")).toBe("x-risu-foo");
  });

  test("prefixes multiple class tokens", () => {
    expect(rewriteClassValue("foo bar baz")).toBe("x-risu-foo x-risu-bar x-risu-baz");
  });

  test("preserves hljs-* tokens (code highlighting carve-out)", () => {
    expect(rewriteClassValue("hljs-keyword foo")).toBe("hljs-keyword x-risu-foo");
  });

  test("idempotent on already-prefixed x-risu-* tokens", () => {
    expect(rewriteClassValue("x-risu-foo bar")).toBe("x-risu-foo x-risu-bar");
  });

  test("tolerates extra whitespace", () => {
    expect(rewriteClassValue("  foo    bar  ")).toBe("x-risu-foo x-risu-bar");
  });

  test("empty string passes through", () => {
    expect(rewriteClassValue("")).toBe("");
  });
});

describe("rewriteHtmlClasses", () => {
  test("rewrites a single class attribute", () => {
    const input = '<div class="foo">x</div>';
    expect(rewriteHtmlClasses(input)).toBe('<div class="x-risu-foo">x</div>');
  });

  test("rewrites multi-token class attribute", () => {
    const input = '<div class="foo bar">x</div>';
    expect(rewriteHtmlClasses(input)).toBe('<div class="x-risu-foo x-risu-bar">x</div>');
  });

  test("handles single-quoted attributes", () => {
    const input = "<span class='foo bar'>y</span>";
    expect(rewriteHtmlClasses(input)).toBe("<span class='x-risu-foo x-risu-bar'>y</span>");
  });

  test("leaves non-class attributes alone", () => {
    const input = '<a href="#x" class="foo" id="bar">z</a>';
    expect(rewriteHtmlClasses(input)).toBe('<a href="#x" class="x-risu-foo" id="bar">z</a>');
  });

  test("preserves hljs and hljs-* tokens inside class attr", () => {
    const input = '<code class="hljs hljs-keyword foo">x</code>';
    expect(rewriteHtmlClasses(input)).toBe(
      '<code class="hljs hljs-keyword x-risu-foo">x</code>',
    );
  });

  test("does not touch content inside class values that look like tags", () => {
    const input = '<div class="foo bar"><span class="baz">in</span></div>';
    expect(rewriteHtmlClasses(input)).toBe(
      '<div class="x-risu-foo x-risu-bar"><span class="x-risu-baz">in</span></div>',
    );
  });

  test("preserves elements without class attribute", () => {
    const input = "<div><span>no class</span></div>";
    expect(rewriteHtmlClasses(input)).toBe(input);
  });
});

describe("rewriteCss — single simple rule", () => {
  test("prefixes class selector + adds .chattext scope", () => {
    const out = rewriteCss(".foo { color: red }");
    expect(out).toContain(".chattext .x-risu-foo");
    expect(out).toContain("color: red");
  });

  test("compound class selectors: all classes rewritten", () => {
    const out = rewriteCss(".foo.bar { color: red }");
    expect(out).toContain(".chattext .x-risu-foo.x-risu-bar");
  });

  test("nested descendant selectors: all classes rewritten, scope prepended", () => {
    const out = rewriteCss(".foo > .bar .baz { color: red }");
    expect(out).toContain(".chattext .x-risu-foo > .x-risu-bar .x-risu-baz");
  });

  test("pseudo-classes survive intact", () => {
    const out = rewriteCss(".foo:hover { color: red }");
    expect(out).toContain(".chattext .x-risu-foo:hover");
  });

  test("attribute selectors preserved (class still renamed)", () => {
    const out = rewriteCss(".foo[data-x='1'] { color: red }");
    expect(out).toContain(".chattext .x-risu-foo[data-x='1']");
  });

  test("selector lists rewritten per-item", () => {
    const out = rewriteCss(".foo, .bar { color: red }");
    expect(out).toContain(".chattext .x-risu-foo");
    expect(out).toContain(".chattext .x-risu-bar");
  });
});

describe("rewriteCss with the document-mounted background scope", () => {
  const scope = BG_CSS_SCOPE;

  test("scopes card rules to the background host so they cannot reach the app", () => {
    expect(rewriteCss(".win{color:red}", scope)).toBe("[data-risu-bg-host] .chattext .x-risu-win{color:red}");
    expect(rewriteCss("div>a{color:red}", scope)).toBe("[data-risu-bg-host] .chattext div>a{color:red}");
  });

  test.each(["body", "html", ":root", "*"])("anchors %s on the host, not the page", (selector) => {
    expect(rewriteCss(`${selector}{color:red}`, scope)).toBe("[data-risu-bg-host]{color:red}");
    expect(rewriteCss(`${selector} .a{color:red}`, scope)).toBe("[data-risu-bg-host] .x-risu-a{color:red}");
  });

  test("scopes rules nested in at-rules", () => {
    expect(rewriteCss("@media (min-width:1px){body{color:red}.a{color:red}}", scope))
      .toBe("@media (min-width:1px){[data-risu-bg-host]{color:red}[data-risu-bg-host] .chattext .x-risu-a{color:red}}");
  });

  test("keeps a document-wide :has() inside a scoped selector", () => {
    expect(rewriteCss(".win:is(:root:has(#box:checked) *){display:flex}", scope))
      .toBe("[data-risu-bg-host] .chattext .x-risu-win:is(:root:has(#box:checked) *){display:flex}");
  });
});

describe("rewriteCss — universal → :host rewrite", () => {
  test("body { ... } → :host { ... }", () => {
    const out = rewriteCss("body { background: red }");
    expect(out).toContain(":host");
    expect(out).not.toContain(".chattext :host");
    expect(out).not.toContain(".chattext body");
  });

  test("html { ... } → :host { ... }", () => {
    const out = rewriteCss("html { font-family: Arial }");
    expect(out).toContain(":host");
  });

  test(":root { --x: 1 } → :host { --x: 1 }", () => {
    const out = rewriteCss(":root { --x: 1 }");
    expect(out).toContain(":host");
  });

  test("* { box-sizing: border-box } → :host { ... }", () => {
    const out = rewriteCss("* { box-sizing: border-box }");
    expect(out).toContain(":host");
  });

  test("body > .foo → :host > .x-risu-foo", () => {
    const out = rewriteCss("body > .foo { color: red }");
    expect(out).toContain(":host > .x-risu-foo");
    expect(out).not.toContain(".chattext :host");
  });

  test("body.dark → :host.dark (class gets rewritten too)", () => {
    const out = rewriteCss("body.dark { color: red }");
    expect(out).toContain(":host.x-risu-dark");
  });

  test("opt-out leaves universal selectors alone", () => {
    const out = rewriteCss("body { background: red }", { rewriteUniversalToHost: false });
    expect(out).not.toContain(":host");
    expect(out).toContain(".chattext body");
  });
});

describe("rewriteCss — rewriteClassNames opt-out", () => {
  test("default: class tokens get x-risu- prefix", () => {
    const out = rewriteCss(".image-container { height: 25em }");
    expect(out).toContain(".x-risu-image-container");
    expect(out).not.toMatch(/\.image-container[\s{]/);
  });
  test("rewriteClassNames=false preserves original class tokens", () => {
    const out = rewriteCss(".image-container { height: 25em }", {
      rewriteClassNames: false,
      scopePrefix: "[data-message-id] ",
    });
    expect(out).toContain(".image-container");
    expect(out).not.toContain("x-risu-");
    expect(out).toContain("[data-message-id] .image-container");
  });
  test("rewriteClassNames=false still applies scope prefix + universal rewrite", () => {
    const out = rewriteCss("body .foo, html .bar { color: red }", {
      rewriteClassNames: false,
      scopePrefix: "[data-message-id] ",
    });
    expect(out).toContain(".foo");
    expect(out).toContain(".bar");
    expect(out).not.toContain("x-risu-");
    expect(out).toContain(":host");
  });
});

describe("rewriteCss — at-rule handling", () => {
  test("@media block recurses", () => {
    const out = rewriteCss("@media (min-width: 600px) { .foo { color: red } }");
    expect(out).toContain("@media");
    expect(out).toContain(".chattext .x-risu-foo");
  });

  test("@supports block recurses", () => {
    const out = rewriteCss("@supports (display: grid) { .foo { display: grid } }");
    expect(out).toContain("@supports");
    expect(out).toContain(".chattext .x-risu-foo");
  });

  test("@keyframes inner selectors NOT rewritten", () => {
    const out = rewriteCss("@keyframes spin { 0% { opacity: 0 } 100% { opacity: 1 } }");
    expect(out).toContain("@keyframes spin");
    expect(out).toContain("0%");
    expect(out).toContain("100%");
    expect(out).not.toContain(".chattext 0%");
  });

  test("@keyframes with from/to keywords NOT rewritten", () => {
    const out = rewriteCss("@keyframes fade { from { opacity: 0 } to { opacity: 1 } }");
    expect(out).toContain("from");
    expect(out).toContain("to");
    expect(out).not.toContain(".chattext from");
  });

  test("@font-face block passes through", () => {
    const css = "@font-face { font-family: 'X'; src: url(x.woff2) }";
    const out = rewriteCss(css);
    expect(out).toContain("@font-face");
    expect(out).toContain("font-family: 'X'");
  });

  test("@font-face declarations are NOT rewritten as selectors (regression: 2026-05-02)", () => {
    const css =
      `@font-face {
        font-family: "Distrela";
        src: url("d.ttf");
      }`;
    const out = rewriteCss(css, { scopePrefix: "[data-message-id] " });
    expect(out).not.toContain("[data-message-id] font-family");
    expect(out).not.toContain("[data-message-id] src:");
    expect(out).toContain('font-family: "Distrela"');
    expect(out).toContain("src: url(");
    expect(out).toContain("d.ttf");
  });

  test("@font-face declarations also preserved with .chattext class-prefix path", () => {
    const css =
      `@font-face {
        font-family: "Distrela";
        src: url("d.ttf");
      }`;
    const out = rewriteCss(css, {
      scopePrefix: ".chattext ",
      rewriteClassNames: true,
    });
    expect(out).not.toContain(".chattext font-family");
    expect(out).not.toContain(".chattext src:");
    expect(out).toContain('font-family: "Distrela"');
  });

  test("@page / @property declaration at-rules also preserved verbatim", () => {
    const out = rewriteCss(
      `@property --foo { syntax: "<color>"; initial-value: red; inherits: false; }`,
      { scopePrefix: "[data-message-id] " },
    );
    expect(out).not.toContain("[data-message-id] syntax");
    expect(out).not.toContain("[data-message-id] initial-value");
    expect(out).toContain('syntax: "<color>"');
    expect(out).toContain("initial-value: red");
  });

  test("@import url(https://...) preserved", () => {
    const out = rewriteCss("@import url('https://fonts.googleapis.com/css2?family=Orbitron');");
    expect(out).toContain("https://fonts.googleapis.com/css2");
  });

  test("@import url(data:...) stubbed to data:, (Risu security posture)", () => {
    const out = rewriteCss("@import url('data:text/css,body{color:red}');");
    expect(out).toContain("data:,");
    expect(out).not.toContain("body{color:red}");
  });

  test("@import with data: without url() wrapper also stubbed", () => {
    const out = rewriteCss("@import 'data:text/css,x';");
    expect(out).toContain("data:,");
  });
});

describe("rewriteCss — edge cases", () => {
  test("preserves comments", () => {
    const out = rewriteCss("/* comment */ .foo { color: red }");
    expect(out).toContain("/* comment */");
    expect(out).toContain(".chattext .x-risu-foo");
  });

  test("empty stylesheet returns empty", () => {
    expect(rewriteCss("")).toBe("");
  });

  test("whitespace-only stylesheet preserved", () => {
    expect(rewriteCss("   \n  ")).toBe("   \n  ");
  });

  test("string literal containing brace does not unbalance parser", () => {
    const out = rewriteCss(`.foo::before { content: "{" }`);
    expect(out).toContain(".x-risu-foo::before");
    expect(out).toContain('content: "{"');
  });

  test("paren-delimited commas inside :is() / :where()", () => {
    const out = rewriteCss(":is(.foo, .bar) { color: red }");
    expect(out).toContain(":is(.x-risu-foo, .x-risu-bar)");
  });

  test("id selector: NOT renamed, but scope prepended", () => {
    const out = rewriteCss("#my-id { color: red }");
    expect(out).toContain(".chattext #my-id");
  });

  test("tag selector: NOT renamed, scope prepended", () => {
    const out = rewriteCss("p { color: red }", { rewriteUniversalToHost: false });
    expect(out).toContain(".chattext p");
  });

  test("malformed CSS does not crash (degrades gracefully)", () => {
    const out = rewriteCss(".foo { color: red");
    expect(typeof out).toBe("string");
  });
});

describe("splitAndRewriteBgBundle", () => {
  test("separates <style> blocks from markup", () => {
    const input = `
<style>
  .foo { color: red }
</style>
<div class="foo">hi</div>
    `;
    const { css, html } = splitAndRewriteBgBundle(input);
    expect(css).toContain(".x-risu-foo");
    expect(css).toContain(".chattext");
    expect(html).toContain('class="x-risu-foo"');
    expect(html).not.toContain("<style");
  });

  test("multiple <style> blocks concatenated", () => {
    const input = `
<style>.a { color: red }</style>
<div class="a"></div>
<style>.b { color: blue }</style>
<div class="b"></div>
    `;
    const { css, html } = splitAndRewriteBgBundle(input);
    expect(css).toContain(".x-risu-a");
    expect(css).toContain(".x-risu-b");
    expect(html).toContain('class="x-risu-a"');
    expect(html).toContain('class="x-risu-b"');
  });

  test("bundle with no <style> produces empty css", () => {
    const { css, html } = splitAndRewriteBgBundle('<div class="foo">x</div>');
    expect(css).toBe("");
    expect(html).toContain('class="x-risu-foo"');
  });

  test("realistic bg_html snippet: large bundled-card pattern", () => {
    const input = `<style>
      @import url('https://fonts.googleapis.com/css2?family=Orbitron');
      :root { --accent: #ff00aa; }
      #sip-wrap { width: 100%; }
      .image-container { width: 300px; height: 400px; }
    </style>
    <div id="sip-wrap">
      <div class="image-container"></div>
    </div>`;
    const { css, html } = splitAndRewriteBgBundle(input);
    expect(css).toContain("fonts.googleapis.com");
    expect(css).toContain(":host");
    expect(css).not.toContain(".chattext :host");
    expect(css).toContain(".chattext #sip-wrap");
    expect(css).toContain(".chattext .x-risu-image-container");
    expect(html).toContain('class="x-risu-image-container"');
    expect(html).toContain('id="sip-wrap"');
  });
});
