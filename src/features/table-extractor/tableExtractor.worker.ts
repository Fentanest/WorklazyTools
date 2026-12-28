/// <reference lib="webworker" />
import { parseDocTables } from "./docTableParser.ts";
import { parseDocxTables } from "./docxTableParser.ts";
import { parseHwpxTables } from "./hwpxTableParser.ts";
import type { TableWorkerRequest, TableWorkerResponse } from "./tableWorkerProtocol.ts";
import type { ExtractionResult } from "./types.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;

function progress(value: number, phase: string) {
  scope.postMessage({ type: "progress", progress: value, phase } satisfies TableWorkerResponse);
}

scope.onmessage = async (event: MessageEvent<TableWorkerRequest>) => {
  const request = event.data;
  try {
    progress(10, "reading");
    let result: ExtractionResult;
    if (request.format === "hwpx") {
      result = await parseHwpxTables(request.buffer, request.options);
    } else if (request.format === "docx") {
      result = await parseDocxTables(request.buffer, request.options);
    } else if (request.format === "doc") {
      result = await parseDocTables(request.buffer, request.options);
    } else {
      result = {
        status: "unreadable",
        errorCode: "UNSUPPORTED",
        tables: [],
        skippedTables: [{ reason: "corrupt", detail: "unsupported format" }],
      };
    }
    progress(95, "parsing");
    scope.postMessage({ type: "result", result } satisfies TableWorkerResponse);
  } catch {
    scope.postMessage({ type: "error", code: "PARSE_FAILED" } satisfies TableWorkerResponse);
  }
};
