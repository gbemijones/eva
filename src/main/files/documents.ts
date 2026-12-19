// New documents in the output folder only (brief section 7). Markdown is saved as written;
// Word (.docx) is built from the same Markdown with the docx library. Always a new file:
// an existing name gets " (v2)", " (v3)"... and the write itself refuses to replace a file.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx'
import { z } from 'zod'
import type { ToolDef } from '../security/gateway'

/** "Q4 report: draft/1" -> "Q4 report draft 1". Letters, digits, spaces, dashes only. */
export function safeName(title: string): string {
  const name = title.replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim()
  return name || 'Untitled'
}

/** Inline **bold** and *italic*; everything else is plain text. */
function runs(text: string): TextRun[] {
  return text
    .split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g)
    .filter(Boolean)
    .map((part) =>
      part.startsWith('**') && part.endsWith('**')
        ? new TextRun({ text: part.slice(2, -2), bold: true })
        : part.length > 2 && part.startsWith('*') && part.endsWith('*')
          ? new TextRun({ text: part.slice(1, -1), italics: true })
          : new TextRun(part)
    )
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3]

/** Markdown subset -> Word: headings, bullet and numbered lists, paragraphs, bold, italic. */
export async function markdownToDocx(markdown: string): Promise<Buffer> {
  const paragraphs: Paragraph[] = []
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line)
    if (heading) paragraphs.push(new Paragraph({ heading: HEADINGS[heading[1]!.length - 1], children: runs(heading[2]!) }))
    else if (bullet) paragraphs.push(new Paragraph({ bullet: { level: 0 }, children: runs(bullet[1]!) }))
    else if (numbered) paragraphs.push(new Paragraph({ children: runs(`${numbered[1]}. ${numbered[2]}`) }))
    else if (line.trim()) paragraphs.push(new Paragraph({ children: runs(line.trim()) }))
    else paragraphs.push(new Paragraph({}))
  }
  return Packer.toBuffer(new Document({ sections: [{ children: paragraphs }] }))
}

/** Writes a new file; never replaces one. Returns the name used. */
export async function saveNew(dir: string, base: string, ext: string, data: string | Buffer): Promise<string> {
  await mkdir(dir, { recursive: true })
  for (let v = 1; v <= 99; v++) {
    const name = v === 1 ? `${base}.${ext}` : `${base} (v${v}).${ext}`
    try {
      await writeFile(join(dir, name), data, { flag: 'wx' }) // wx: fail if it exists
      return name
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  throw new Error('Too many versions with this title')
}

const SaveArgs = z
  .object({
    title: z.string().trim().min(1).max(120),
    format: z.enum(['md', 'docx']),
    content: z.string().min(1).max(100_000).describe('The full document in Markdown (headings, lists, **bold**, *italic*)')
  })
  .strict()
type SaveArgs = z.infer<typeof SaveArgs>

/** outputDir: absolute path of the output folder; shown as outputLabel (e.g. ~/Eva/Output). */
export function saveDocumentTool(outputDir: string, outputLabel: string): ToolDef<SaveArgs> {
  return {
    name: 'save_document',
    description: `Save a new document (Markdown or Word) in ${outputLabel}. The user sees the full draft and must approve before it is saved. Never overwrites: a repeated title becomes a new version.`,
    category: 'prepare',
    input: SaveArgs,
    describe: (a) => `Save "${safeName(a.title)}.${a.format}" in ${outputLabel}`,
    preview: (a) => a.content,
    isSensitive: () => true, // brief: saved only after the owner confirms the draft
    run: async (a) => {
      const data = a.format === 'md' ? a.content : await markdownToDocx(a.content)
      const name = await saveNew(outputDir, safeName(a.title), a.format, data)
      return { saved: `${outputLabel}/${name}` }
    }
  }
}
