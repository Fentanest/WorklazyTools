/// <reference lib="webworker" />

import { format as formatSql, type SqlLanguage } from "sql-formatter";

import {
  collapseSql,
  formatJsonText,
  formatXml,
  formatYamlText,
  FormatterError,
  sqlErrorPosition,
} from "./formatterCore";

type FormatKind = "json" | "sql" | "xml" | "yaml";

self.onmessage = (event: MessageEvent<{ kind: FormatKind; mode: "pretty" | "minify"; text: string; indent: number; dialect?: SqlLanguage; language?: string }>) => {
  try {
    const { kind, mode, text, indent } = event.data;
    const korean = event.data.language !== "en";
    let result = "";
    let warning = "";
    if (kind === "json") {
      const formatted = formatJsonText(text, mode, indent, korean);
      result = formatted.result;
      warning = formatted.warning;
    }
    if (kind === "sql") {
      const dialect = event.data.dialect ?? "sql";
      let formatted: string;
      try {
        formatted = formatSql(text, { language: dialect, tabWidth: indent, keywordCase: "upper", linesBetweenQueries: 1 });
      } catch (error) {
        const position = sqlErrorPosition(error);
        throw new FormatterError(error instanceof Error ? error.message : String(error), position.line, position.column);
      }
      result = mode === "pretty" ? formatted : collapseSql(formatted, dialect === "mysql" || dialect === "mariadb");
    }
    if (kind === "xml") {
      result = formatXml(text, mode, indent, korean);
    }
    if (kind === "yaml") {
      const formatted = formatYamlText(text, mode, indent, korean);
      result = formatted.result;
      warning = formatted.warning;
    }
    self.postMessage({ type: "result", result, warning });
  } catch (error) {
    const line = error instanceof FormatterError ? error.line : undefined;
    const column = error instanceof FormatterError ? error.column : undefined;
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : (event.data.language !== "en" ? "문법을 확인하지 못했습니다." : "The syntax could not be checked."),
      line,
      column,
    });
  }
};

export {};
