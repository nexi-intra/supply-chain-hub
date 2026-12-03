// Simpel, DOM-baseret HTML-sanitisering (samme teknik som docxImporter.ts's DOMParser-walker) —
// bruges når vi renderer mammoth.js's docx->HTML-output direkte via dangerouslySetInnerHTML
// (GuideViewer.tsx's "Original formatering"-visning). mammoth genererer selv ikke <script>/event-
// handlere, men vi fjerner dem alligevel som et ekstra lag, i tilfælde af usædvanlige/manipulerede
// dokumenter (fx et hyperlink-felt med et javascript:-, vbscript:- eller data:-target).
const DANGEROUS_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM'])

const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'action', 'formaction'])
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel'])

/**
 * Whether an attribute may stay. Event handlers (on…) never. An address only with a known link type (or none: relative
 * and #anchors); `data:image/…` only as the picture of an <img>, which is how mammoth embeds a document's pictures.
 */
export function isSafeAttribute(tagName: string, attribute: string, rawValue: string): boolean {
  const name = attribute.toLowerCase()
  if (name.startsWith('on')) return false
  if (!URL_ATTRIBUTES.has(name)) return true
  // As a browser reads it: blanks and control characters do not count in the scheme.
  const value = rawValue.replace(/[\u0000-\u0020]/g, '').toLowerCase()
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(value)?.[1]
  if (!scheme || SAFE_SCHEMES.has(scheme)) return true
  return scheme === 'data' && tagName.toUpperCase() === 'IMG' && name === 'src' && value.startsWith('data:image/')
}

export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (DANGEROUS_TAGS.has(child.tagName)) {
        child.remove()
        continue
      }
      for (const attr of Array.from(child.attributes)) {
        if (!isSafeAttribute(child.tagName, attr.name, attr.value)) child.removeAttribute(attr.name)
      }
      walk(child)
    }
  }

  walk(doc.body)
  return doc.body.innerHTML
}
