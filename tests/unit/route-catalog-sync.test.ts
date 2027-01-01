import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { HOME_TOOLS, VIDEO_DIRECT_PATHS as STATIC_VIDEO_DIRECT_PATHS } from "../../scripts/static/route-catalog.mjs";
import { VIDEO_DIRECT_PATHS } from "../../src/features/video-studio/videoDirectPaths.ts";

function homeToolIdsFromPage(): string[] {
  const source = readFileSync(new URL("../../src/pages/HomePage.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("HomePage.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let ids: string[] | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "HOME_TOOL_IDS" && node.initializer) {
      let expression = node.initializer;
      if (ts.isAsExpression(expression)) expression = expression.expression;
      if (ts.isArrayLiteralExpression(expression)) {
        ids = expression.elements.map((element) => {
          if (!ts.isStringLiteral(element)) throw new Error("HOME_TOOL_IDS contains a non-string entry");
          return element.text;
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(ids, "HOME_TOOL_IDS declaration not found in src/pages/HomePage.tsx");
  return ids;
}

test("static HOME_TOOLS matches HomePage HOME_TOOL_IDS in items and order", () => {
  assert.deepEqual([...HOME_TOOLS], homeToolIdsFromPage());
});

test("static VIDEO_DIRECT_PATHS matches video studio direct paths in items and order", () => {
  assert.deepEqual([...STATIC_VIDEO_DIRECT_PATHS], [...VIDEO_DIRECT_PATHS]);
});
