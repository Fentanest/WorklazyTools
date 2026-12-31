import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { VIDEO_STUDIO_PUBLIC } from "../src/app/publicServiceConfig.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const registryPath = path.resolve(testDirectory, "../src/app/toolRegistry.ts");
const registrySource = fs.readFileSync(registryPath, "utf8");
const sourceFile = ts.createSourceFile(registryPath, registrySource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

const toolsDeclaration = sourceFile.statements
  .filter(ts.isVariableStatement)
  .flatMap((statement) => statement.declarationList.declarations)
  .find((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === "allTools");

const catalogArray = toolsDeclaration?.initializer && ts.isSatisfiesExpression(toolsDeclaration.initializer)
  ? toolsDeclaration.initializer.expression : toolsDeclaration?.initializer;
if (!catalogArray || !ts.isArrayLiteralExpression(catalogArray)) {
  throw new Error("Could not derive visual routes from src/app/toolRegistry.ts.");
}

const propertyText = (entry, name) => {
  const property = entry.properties.find((candidate) => (
    ts.isPropertyAssignment(candidate)
    && ((ts.isIdentifier(candidate.name) && candidate.name.text === name)
      || (ts.isStringLiteral(candidate.name) && candidate.name.text === name))
  ));
  return property && ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)
    ? property.initializer.text
    : undefined;
};

export const availableToolRoutes = Object.freeze(catalogArray.elements
  .filter(ts.isObjectLiteralExpression)
  .map((entry) => ({
    id: propertyText(entry, "id"),
    path: propertyText(entry, "path"),
    status: propertyText(entry, "status"),
  }))
  .filter((entry) => entry.id && entry.path && entry.status === "available" && (entry.id !== "video-studio" || VIDEO_STUDIO_PUBLIC))
  .map(({ id, path: routePath }) => Object.freeze({
    id: `${id}-empty`,
    toolId: id,
    path: routePath,
    kind: "tool",
    readySelector: ".page:not(.tool-route-loading)",
  })));

// Deliberately independent of the product registry: adding a tool requires an
// explicit review of this expected list as well as the registry itself.
export const expectedToolIds = Object.freeze([
  "foliotrace", "market-calendar", "product-banner",
  "image-compare", "folder-compare",
  "excel-merger", "excel-compare", "excel-cleaner", "excel-lookup", "table-extractor", "document-generator", "pdf-editor", "pdf-converter", "document-markdown", "document-compare", "pre-send-check", "document-compressor", "pdf-compare",
  "hwp-editor", "office-editor", ...(VIDEO_STUDIO_PUBLIC ? ["video-studio"] : []), "audio-studio", "image-studio", "photo-editor",
  "text-compare", "text-tools", "text-formatter", "work-calculator", "timezone-calculator", "tenure-calculator",
  "document-redactor", "payroll-calculator", "image-privacy", "security-tools", "qr-studio", "data-converter",
]);

export function assertToolRoutes(routes, expected = expectedToolIds) {
  const ids = routes.map(({ toolId }) => toolId);
  const missing = expected.filter((id) => !ids.includes(id));
  const unexpected = ids.filter((id) => !expected.includes(id));
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (missing.length || unexpected.length || duplicates.length || new Set(expected).size !== expected.length) {
    throw new Error(`Tool registry mismatch: ${JSON.stringify({ missing, unexpected, duplicates })}`);
  }
  return { count: ids.length, missing, unexpected, duplicates };
}

assertToolRoutes(availableToolRoutes);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Tool registry passed: ${JSON.stringify(assertToolRoutes(availableToolRoutes))}`);
}
