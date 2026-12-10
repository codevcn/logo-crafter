import { SaxesParser, type SaxesTagNS } from "saxes";
import { AppError } from "../../errors/codes.js";
import {
  MAX_SVG_ELEMENTS,
  MAX_SVG_INPUT_BYTES,
  MAX_SVG_NESTING_DEPTH,
} from "../../schemas/constants.js";

export interface ParsedSvgElement {
  local: string;
  uri: string;
  depth: number;
  attributes: Record<string, { name: string; local: string; prefix: string; uri: string; value: string }>;
  textContent: string;
}

export interface ParsedSvgTree {
  byteSize: number;
  elements: ParsedSvgElement[];
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/**
 * Streaming XML parser using `saxes@^6.0.0` (`D04`, never regex-only XML parsing).
 * Fails closed on malformed XML, DOCTYPE/ENTITY, CDATA, PIs, unexpected namespaces,
 * excessive nesting depth (>32), excessive elements (>20,000), and unexpected text outside title/desc.
 */
export function parseSvgStreamBounded(buf: Buffer, maxBytes = MAX_SVG_INPUT_BYTES): ParsedSvgTree {
  if (buf.length === 0 || buf.length > maxBytes) {
    throw new AppError(
      "INVALID_INPUT",
      `SVG byte size (${buf.length}) is empty or exceeds ${maxBytes} bytes.`,
    );
  }
  if (buf.includes(0)) {
    throw new AppError("INVALID_INPUT", "SVG content must not contain binary NUL bytes.");
  }

  let xmlText = buf.toString("utf8");
  if (xmlText.charCodeAt(0) === 0xfeff) {
    xmlText = xmlText.slice(1);
  }
  const trimmed = xmlText.trim();
  if (!trimmed.startsWith("<")) {
    throw new AppError("INVALID_INPUT", "SVG document must start with XML/SVG markup.");
  }

  const parser = new SaxesParser({ xmlns: true, position: false });
  const elements: ParsedSvgElement[] = [];
  const stack: ParsedSvgElement[] = [];
  let rootOpened = false;
  let rootClosed = false;
  let failureMessage: string | null = null;

  const fail = (msg: string) => {
    if (!failureMessage) {
      failureMessage = msg;
    }
  };

  parser.on("error", () => {
    fail("SVG XML syntax is malformed.");
  });

  parser.on("doctype", () => {
    fail("SVG DOCTYPE and ENTITY declarations are prohibited.");
  });

  parser.on("processinginstruction", () => {
    fail("XML processing instructions are prohibited in SVG.");
  });

  parser.on("cdata", () => {
    fail("CDATA sections are prohibited in restricted static SVG.");
  });

  parser.on("opentag", (tag: SaxesTagNS) => {
    if (failureMessage) return;

    if (rootClosed) {
      fail("SVG document must contain exactly one root element.");
      return;
    }
    if (!rootOpened) {
      rootOpened = true;
      if (tag.local !== "svg") {
        fail("SVG root element must be <svg>.");
        return;
      }
    }

    if (tag.uri && tag.uri !== SVG_NS) {
      fail("SVG elements must not reference external or unsupported XML namespaces.");
      return;
    }

    if (elements.length >= MAX_SVG_ELEMENTS) {
      fail(`SVG element count exceeds maximum allowed limit (${MAX_SVG_ELEMENTS}).`);
      return;
    }

    const depth = stack.length + 1;
    if (depth > MAX_SVG_NESTING_DEPTH) {
      fail(`SVG nesting depth exceeds maximum allowed limit (${MAX_SVG_NESTING_DEPTH}).`);
      return;
    }

    const attrs: ParsedSvgElement["attributes"] = {};
    for (const [key, attr] of Object.entries(tag.attributes)) {
      const isXmlns = attr.name === "xmlns" || attr.prefix === "xmlns";
      if (isXmlns) {
        if (attr.value !== SVG_NS && attr.value !== XLINK_NS) {
          fail("SVG xmlns declaration references an unsupported namespace URI.");
          return;
        }
      }
      attrs[key] = {
        name: attr.name,
        local: attr.local,
        prefix: attr.prefix,
        uri: attr.uri,
        value: attr.value,
      };
    }

    const node: ParsedSvgElement = {
      local: tag.local,
      uri: tag.uri,
      depth,
      attributes: attrs,
      textContent: "",
    };
    elements.push(node);
    stack.push(node);
  });

  parser.on("text", (text: string) => {
    if (failureMessage) return;
    if (text.trim().length === 0) return;

    const top = stack[stack.length - 1];
    if (!top || (top.local !== "title" && top.local !== "desc")) {
      fail("Unexpected text content outside <title> or <desc> elements.");
      return;
    }
    if (top.textContent.length + text.length > 1024) {
      fail("SVG <title> or <desc> text exceeds 1024 characters.");
      return;
    }
    top.textContent += text;
  });

  parser.on("closetag", () => {
    if (failureMessage) return;
    stack.pop();
    if (stack.length === 0) {
      rootClosed = true;
    }
  });

  try {
    parser.write(xmlText).close();
  } catch {
    if (!failureMessage) {
      failureMessage = "SVG XML stream failed to parse cleanly.";
    }
  }

  if (failureMessage) {
    throw new AppError("INVALID_INPUT", failureMessage);
  }
  if (!rootOpened || !rootClosed || elements.length === 0) {
    throw new AppError("INVALID_INPUT", "SVG document is incomplete or unclosed.");
  }

  return {
    byteSize: buf.length,
    elements,
  };
}
