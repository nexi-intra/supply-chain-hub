const test = require('node:test')
const assert = require('node:assert/strict')
const JSZip = require('jszip')
const { docxParagraphs } = require('./docxText.cjs')

async function docx(body) {
  const zip = new JSZip()
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

test('docxParagraphs joins the runs of a paragraph, turns tabs and line breaks into blanks and skips empty paragraphs', async () => {
  const buffer = await docx([
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Modtagelse</w:t></w:r></w:p>',
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Scan </w:t></w:r><w:r><w:t>pallen</w:t><w:tab/><w:t>og</w:t><w:br/><w:t>stil den   på plads</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>   </w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="Overskrift2"/></w:pPr><w:r><w:t>Afslut</w:t></w:r></w:p>',
  ].join(''))
  assert.deepEqual(docxParagraphs(buffer), [
    { heading: true, text: 'Modtagelse' },
    { heading: false, text: 'Scan pallen og stil den på plads' },
    { heading: true, text: 'Afslut' },
  ])
})

test('docxParagraphs decodes entities to plain text; text that looks like a tag stays text and no markup is left', async () => {
  const buffer = await docx([
    '<w:p><w:r><w:t>K&#248;ge &amp; Br&#xF8;ndby: 5 &lt; 7 &quot;ja&quot;</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>a</w:t></w:r><w:r><w:instrText>HYPERLINK "javascript:x"</w:instrText></w:r><w:r><w:t>b</w:t></w:r></w:p>',
  ].join(''))
  assert.deepEqual(docxParagraphs(buffer).map(paragraph => paragraph.text), [
    'Køge & Brøndby: 5 < 7 "ja"',
    '<script>alert(1)</script>',
    'ab',
  ])
})
