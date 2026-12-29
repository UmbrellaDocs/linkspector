import { brotliDecompressSync } from 'zlib'
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal'
import wasm from './markdown-parser-wasm.js'

const decoder = new TextDecoder()
const encoder = new TextEncoder()
// Links URLs and email addresses in text that the parser leaves alone, such as
// "[info@example.org]". remark-gfm does the same after it parses.
const [linkAddresses] = gfmAutolinkLiteralFromMarkdown().transforms
let parser = null

function getParser() {
  if (!parser) {
    const module = new WebAssembly.Module(
      brotliDecompressSync(Buffer.from(wasm, 'base64'))
    )
    parser = new WebAssembly.Instance(module).exports
  }
  return parser
}

/**
 * Parses GitHub Flavored Markdown.
 *
 * @param {string} markdownText - The Markdown to parse.
 * @returns {Object} An mdast tree with only the links, images, definitions,
 * headings, HTML, and text that may have an address. See parser/src/lib.rs.
 */
function parseMarkdown(markdownText) {
  const { memory, allocate, parse, result_address, result_length, release } =
    getParser()
  try {
    // Read memory.buffer again after each call, since it changes when it grows
    const bytes = encoder.encode(markdownText)
    const address = allocate(bytes.length) >>> 0
    new Uint8Array(memory.buffer, address, bytes.length).set(bytes)

    const result = parse(address, bytes.length)
    const json = decoder.decode(
      new Uint8Array(
        memory.buffer,
        result_address(result) >>> 0,
        result_length(result)
      )
    )
    release(result)
    const tree = JSON.parse(json)
    tree.children = tree.children.flatMap((node) => {
      if (node.type !== 'text' && node.type !== 'heading') return [node]
      // One at a time, since this is slow for trees with many nodes
      const part = { type: 'root', children: [node] }
      linkAddresses(part)
      return part.children
    })
    return tree
  } catch (error) {
    // A parser that failed can't be used again
    parser = null
    throw error
  }
}

export { parseMarkdown }
