import sanitizeHtml from 'sanitize-html';

const NOTE_CONTENT_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'u',
    's', 'strike', 'sub', 'sup', 'a', 'span', 'br', 'blockquote', 'pre', 'code',
    'hr', 'label', 'input', 'div', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  ],
  allowedAttributes: {
    a: ['href', 'title'],
    span: ['style'],
    p: ['style'],
    h1: ['style'],
    h2: ['style'],
    h3: ['style'],
    ul: ['data-type', 'style'],
    ol: ['data-type', 'start', 'type'],
    li: ['data-type', 'data-checked', 'style'],
    input: ['type', 'checked', 'disabled'],
    img: ['src', 'alt', 'title', 'width', 'height'],
    table: ['style'],
    th: ['style', 'colspan', 'rowspan'],
    td: ['style', 'colspan', 'rowspan'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel', 'data'],
  allowedSchemesByTag: {
    img: ['https', 'http'],
  },
  exclusiveFilter(frame) {
    if (frame.tag === 'img') {
      const source = String(frame.attribs?.src ?? '').trim();
      if (!/^https?:\/\/[^\s]+$/i.test(source)) return true;
    }
    return false;
  },
  allowProtocolRelative: false,
  allowedStyles: {
    span: {
      color: [/^(#[\da-f]{3,8}|[a-z]{1,24}|rgba?\(\s*[\d.%\s,]+\)|hsla?\(\s*[\d.%\s,deg]+\))$/i],
      'font-family': [/^[a-z\d "'(),_-]+$/i],
      'font-size': [/^(\d+(?:\.\d+)?(px|pt|em|rem|%)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)$/i],
      'text-align': [/^(left|right|center|justify)$/i],
    },
    p: { 'text-align': [/^(left|right|center|justify)$/i] },
    h1: { 'text-align': [/^(left|right|center|justify)$/i] },
    h2: { 'text-align': [/^(left|right|center|justify)$/i] },
    h3: { 'text-align': [/^(left|right|center|justify)$/i] },
  },
};

/** Strip executable markup while retaining the formatting supported by the note editor. */
export function sanitizeNoteContent(content: string): string {
  return sanitizeHtml(content, NOTE_CONTENT_OPTIONS);
}
