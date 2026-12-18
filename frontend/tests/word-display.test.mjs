import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Use the existing compiler and React runtime, without adding a test dependency.
const require = createRequire(import.meta.url);
const compiled = ts
  .transpileModule(
    readFileSync(new URL("../src/WordDisplay.tsx", import.meta.url), "utf8"),
    {
      compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.ESNext },
    },
  )
  .outputText.replace(
    '"react"',
    JSON.stringify(pathToFileURL(require.resolve("react")).href),
  );
const { WordDisplay, PersonalIpaContext } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);
const render = (props) =>
  renderToStaticMarkup(React.createElement(WordDisplay, props));

test("IPA is visible beside spelling with all required Unicode symbols intact", () => {
  const ipa = "/ə ɪ ʊ θ ð ˈ ˌ/";
  const html = render({ word: "pronunciation", ipa });
  assert.ok(html.includes('lang="en"'));
  assert.ok(html.includes('lang="en-US"'));
  assert.ok(html.includes(ipa));
  assert.ok(html.indexOf("pronunciation") < html.indexOf(ipa));
  assert.ok(!html.includes("<button"));
});

test("absent, blank, or invalid typed IPA produces no placeholder or empty label", () => {
  for (const ipa of [undefined, null, "", "  ", 123]) {
    const html = render({ word: "apple", ipa });
    assert.ok(html.includes("apple"));
    assert.ok(!html.includes("word-ipa"));
    assert.ok(!/undefined|null|待补充|—/.test(html));
  }
});

test("supplied IPA is trimmed, never converted or injected as markup", () => {
  const html = render({ word: "<script>", ipa: "  /ˌoʊvɚˈkʌm/  " });
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes(">/ˌoʊvɚˈkʌm/</span>"));
  assert.ok(!html.includes("<script>"));
});

test("personal IPA follows stable word ID without rewriting historical fallback", () => {
  const renderPersonal = (props) =>
    renderToStaticMarkup(
      React.createElement(
        PersonalIpaContext.Provider,
        { value: { a: "/sɔlv/", b: null } },
        React.createElement(WordDisplay, props),
      ),
    );
  assert.ok(
    renderPersonal({ word: "solve", wordId: "a", ipa: "/sɑlv/" }).includes(
      ">/sɔlv/</span>",
    ),
  );
  assert.ok(
    renderPersonal({ word: "solve", wordId: "b", ipa: "/sɑlv/" }).includes(
      ">/sɑlv/</span>",
    ),
  );
  assert.ok(
    renderPersonal({ word: "solve", ipa: "/sɑlv/" }).includes(">/sɑlv/</span>"),
  );
});

test("hidden IPA omits both original and personal pronunciation from text and accessibility labels", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      PersonalIpaContext.Provider,
      { value: { sample: "/sɔlv/" } },
      React.createElement(WordDisplay, {
        word: "solve",
        ipa: "/sɑlv/",
        wordId: "sample",
        showIpa: false,
      }),
    ),
  );
  assert.ok(html.includes("solve"));
  assert.ok(!html.includes("/sɔlv/") && !html.includes("/sɑlv/"));
  assert.ok(!html.includes("word-ipa") && !html.includes("美式音标"));
});
