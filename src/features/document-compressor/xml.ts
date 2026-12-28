import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

type XmlDocument = ReturnType<DOMParser["parseFromString"]>;
type XmlElement = ReturnType<XmlDocument["getElementsByTagName"]>[number];

export function parseXmlStrict(xml: string): XmlDocument {
  let errorMessage = "";
  try {
    const document = new DOMParser({
      onError: (level, message) => {
        errorMessage = `${level}: ${message}`;
        throw new Error(errorMessage);
      },
    }).parseFromString(xml, "application/xml");
    if (!document.documentElement) throw new Error("Missing document element.");
    return document;
  } catch (error) {
    throw new Error(`XML_INVALID: ${error instanceof Error ? error.message : errorMessage || String(error)}`);
  }
}

export function serializeXml(document: XmlDocument): string {
  return new XMLSerializer().serializeToString(document);
}

export function localNameOf(element: XmlElement): string {
  return element.localName ?? element.nodeName.split(":").pop() ?? element.nodeName;
}

export function allElements(document: XmlDocument): XmlElement[] {
  return Array.from(document.getElementsByTagName("*"));
}

export type { XmlDocument, XmlElement };
