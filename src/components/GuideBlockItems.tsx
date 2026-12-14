import { Fragment } from "react";

import { guideLinkParts, splitGuideTableRow, type ToolGuideLink } from "../i18n/guideData";

// Deep guides keep table rows inside `items` so the unchanged static generator
// can print every cell. This renderer is the single place that turns those
// " | "-joined rows into a table and that turns plain https URLs into links.
function GuideText({ children }: { children: string }) {
  const parts = guideLinkParts(children);
  if (!parts.some((part) => part.href)) return <>{children}</>;
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {part.href
            ? <a href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a>
            : part.text}
        </Fragment>
      ))}
    </>
  );
}

export function GuideBlockItems({ paragraphs, items, columns, ordered, link }: {
  paragraphs?: string[];
  items?: string[];
  columns?: string[];
  ordered?: boolean;
  link?: ToolGuideLink;
}) {
  const rows = columns ? (items ?? []).map(splitGuideTableRow) : [];
  return (
    <>
      {paragraphs?.map((paragraph) => <p key={paragraph}><GuideText>{paragraph}</GuideText></p>)}
      {columns ? (
        <div className="ui-tool-guide-table-wrap">
          <table className="ui-tool-guide-table">
            <thead>
              <tr>
                {columns.map((column) => <th scope="col" key={column}>{column}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((cells, rowIndex) => (
                <tr key={`${rowIndex}-${cells[0] ?? ""}`}>
                  {cells.map((cell, cellIndex) => (
                    <td key={cellIndex}><GuideText>{cell}</GuideText></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : items?.length ? (
        ordered
          ? <ol>{items.map((item) => <li key={item}><GuideText>{item}</GuideText></li>)}</ol>
          : <ul>{items.map((item) => <li key={item}><GuideText>{item}</GuideText></li>)}</ul>
      ) : null}
      {link && (
        <p className="ui-tool-guide-link">
          <a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>
        </p>
      )}
    </>
  );
}
