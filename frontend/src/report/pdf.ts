import type { Content, ContentText, TDocumentDefinitions } from 'pdfmake/interfaces'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { readChart, readTable, type Chart, type Table } from '../chat/artifactData'
import { chartSVG } from '../chat/chartSpec'
import { artifactRefPattern, type LoadArtifact } from '../chat/useArtifacts'

interface MarkdownNode {
  type: string
  children?: MarkdownNode[]
  value?: string
  url?: string
  alt?: string | null
  depth?: number
  ordered?: boolean | null
  start?: number | null
}

const green = '#176b58'
const ink = '#25372d'
const muted = '#53675c'
const line = '#dae5da'

function inline(node: MarkdownNode): ContentText {
  const text = node.children?.map(inline) ?? node.value ?? node.alt ?? ''
  switch (node.type) {
    case 'strong': return { text, bold: true }
    case 'emphasis': return { text, italics: true }
    case 'delete': return { text, decoration: 'lineThrough' }
    case 'inlineCode': return { text, background: '#edf4ed', color: green }
    case 'break': return { text: '\n' }
    case 'html': return { text: /^<br\s*\/?>(?:\n)?$/i.test(node.value ?? '') ? '\n' : '' }
    case 'link': return { text, color: green, link: /^https?:\/\//i.test(node.url ?? '') ? node.url : undefined }
    default: return { text }
  }
}

function table(headers: Content[], rows: Content[][]): Content {
  return {
    table: {
      headerRows: 1,
      widths: headers.map(() => '*'),
      body: [headers.map((cell) => ({ stack: [cell], bold: true, color: green, fillColor: '#edf4ed' })), ...rows],
    },
    layout: 'lightHorizontalLines',
    margin: [0, 5, 0, 12],
  }
}

async function figure(chart: Chart, source: Table): Promise<Content> {
  return {
    unbreakable: true,
    stack: [
      { text: chart.title, style: 'figureTitle' },
      { svg: await chartSVG(chart, source), fit: [500, 194], alignment: 'center' },
    ],
    margin: [0, 7, 0, 15],
  }
}

async function chartFigure(node: MarkdownNode, load: LoadArtifact): Promise<Content> {
  const ref = node.url?.startsWith('chart:') ? node.url.slice(6) : ''
  if (!artifactRefPattern.test(ref)) return { text: node.alt ?? '', italics: true }
  const chart = readChart(await load(ref))
  return figure(chart, readTable(await load(chart.source)))
}

async function blocks(nodes: MarkdownNode[], load: LoadArtifact): Promise<Content[]> {
  const output: Content[] = []
  for (const node of nodes) {
    const children = node.children ?? []
    switch (node.type) {
      case 'paragraph': {
        let text: ContentText[] = []
        for (const part of children) {
          if (part.type === 'image' && part.url?.startsWith('chart:')) {
            if (text.length) output.push({ text, style: 'paragraph' })
            text = []
            output.push(await chartFigure(part, load))
          } else {
            text.push(inline(part))
          }
        }
        if (text.length) output.push({ text, style: 'paragraph' })
        break
      }
      case 'heading':
        output.push({ text: children.map(inline), style: (node.depth ?? 1) > 2 ? 'subheading' : 'heading' })
        break
      case 'blockquote':
        output.push({ stack: await blocks(children, load), color: muted, italics: true, margin: [16, 4, 0, 6] })
        break
      case 'list': {
        const items = await Promise.all(children.map(async (child) => ({ stack: await blocks(child.children ?? [], load) })))
        output.push(node.ordered ? { ol: items, start: node.start ?? undefined, margin: [0, 2, 0, 7] } : { ul: items, margin: [0, 2, 0, 7] })
        break
      }
      case 'code':
        output.push({ text: node.value ?? '', color: green, background: '#edf4ed', style: 'paragraph' })
        break
      case 'table': {
        const rows = children.map((row) => (row.children ?? []).map((cell) => ({ text: (cell.children ?? []).map(inline) })))
        if (rows[0]?.length) output.push(table(rows[0], rows.slice(1)))
        break
      }
    }
  }
  return output
}

function report(title: string, subtitle: string, content: Content[]): TDocumentDefinitions {
  return {
    info: { title, author: 'European Solar Observatory' },
    pageSize: 'A4',
    pageMargins: [46, 55, 46, 47],
    defaultStyle: { fontSize: 10.5, color: ink, lineHeight: 1.25 },
    header: {
      text: 'EUROPEAN SOLAR OBSERVATORY',
      color: green, bold: true, fontSize: 8, characterSpacing: 1.25, margin: [46, 26, 46, 0],
    },
    footer: (page, pages) => ({
      columns: [{ text: 'European Solar Observatory', color: muted }, { text: `${page} / ${pages}`, color: muted, alignment: 'right' }],
      margin: [46, 13, 46, 0], fontSize: 8,
    }),
    styles: {
      heading: { fontSize: 15, bold: true, color: green, margin: [0, 12, 0, 5] },
      subheading: { fontSize: 11.5, bold: true, margin: [0, 9, 0, 4] },
      paragraph: { margin: [0, 0, 0, 7] },
      figureTitle: { fontSize: 11, bold: true, color: green, margin: [0, 0, 0, 5] },
    },
    content: [
      { text: title, fontSize: 26, bold: true, margin: [0, 0, 0, 6] },
      { text: subtitle, fontSize: 9.5, color: muted, margin: [0, 0, 0, 11] },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 499, y2: 0, lineColor: line, lineWidth: 1 }], margin: [0, 0, 0, 13] },
      ...content,
    ],
  }
}

async function download(definition: TDocumentDefinitions, file: string) {
  const [{ default: pdf }, { default: fonts }] = await Promise.all([
    import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts'),
  ])
  pdf.addVirtualFileSystem(fonts)
  await pdf.createPdf(definition).download(file)
}

export async function exportAnswer(title: string, question: string, markdown: string, load: LoadArtifact) {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown)
  const content = await blocks(tree.children, load)
  await download(report(title, `Agent report · ${new Date().toISOString().slice(0, 10)} UTC`, [
    ...(question ? [{ text: question, color: muted, italics: true, margin: [0, 0, 0, 12] } as Content] : []),
    ...content,
  ]), 'solar-agent-report.pdf')
}

export async function exportDashboard(
  area: string, date: string, metrics: { label: string; value: string; detail: string }[],
  charts: { chart: Chart; table: Table }[],
) {
  const figures = await Promise.all(charts.map(({ chart, table }) => figure(chart, table)))
  await download(report('Solar energy in Europe', `${area} · Dashboard snapshot · ${date} UTC`, [
    table(['Indicator', 'Value', 'Coverage'], metrics.map(({ label, value, detail }) => [label, value, detail])),
    ...figures,
    { text: 'Data sources', style: 'heading' },
    { text: 'Grid generation · Fraunhofer ISE Energy-Charts (CC BY 4.0)', link: 'https://api.energy-charts.info/', color: green, style: 'paragraph' },
    { text: 'Irradiance forecast · Open-Meteo (CC BY 4.0)', link: 'https://open-meteo.com/en/docs', color: green },
  ]), 'european-solar-dashboard.pdf')
}
