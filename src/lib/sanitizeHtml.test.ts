import { describe, expect, it } from 'vitest'
import { isSafeAttribute } from './sanitizeHtml'

describe('isSafeAttribute (what a Word guide shown with its original formatting may keep)', () => {
  it.each([
    ['A', 'href', 'https://example.com/guide'],
    ['A', 'href', 'http://intranet/side'],
    ['A', 'href', 'mailto:lager@example.com'],
    ['A', 'href', 'tel:+4512345678'],
    ['A', 'href', '#afsnit-2'],
    ['A', 'href', 'guides/side.html'],
    ['IMG', 'src', 'data:image/png;base64,iVBORw0KGgo='],
    ['IMG', 'src', 'DATA:image/jpeg;base64,/9j/4AAQ'],
    ['P', 'class', 'note'],
    ['A', 'title', 'javascript: er et sprog'],
  ])('keeps <%s %s="%s">', (tag, name, value) => {
    expect(isSafeAttribute(tag, name, value)).toBe(true)
  })

  it.each([
    ['A', 'href', 'javascript:alert(1)'],
    ['A', 'href', 'JaVaScRiPt:alert(1)'],
    // Browsers skip leading blanks and drop tabs and line breaks inside the scheme.
    ['A', 'href', ' java\tscr\nipt:alert(1)'],
    ['A', 'href', 'vbscript:msgbox(1)'],
    ['A', 'href', 'data:text/html,<script>alert(1)</script>'],
    // A picture as data is only a picture in <img src>.
    ['A', 'href', 'data:image/svg+xml;base64,PHN2Zz4='],
    ['IMG', 'src', 'data:text/html;base64,PHNjcmlwdD4='],
    ['IMG', 'src', 'javascript:alert(1)'],
    ['A', 'xlink:href', 'javascript:alert(1)'],
    ['BUTTON', 'formaction', 'javascript:alert(1)'],
    ['A', 'href', 'file:///C:/Windows/system32/calc.exe'],
    ['IMG', 'onerror', 'alert(1)'],
    ['P', 'ONCLICK', 'alert(1)'],
  ])('removes <%s %s="%s">', (tag, name, value) => {
    expect(isSafeAttribute(tag, name, value)).toBe(false)
  })
})
