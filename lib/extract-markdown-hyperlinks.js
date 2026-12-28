import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { visit } from 'unist-util-visit'
import { doReplacements } from './handle-links-modification.js'
import { getDisabledLines } from './get-disabled-lines.js'
import { getAnchors } from './get-anchors.js'

//
// Function: extractMarkdownHyperlinks
// Description: Extracts all links from a markdown string
// Arguments:
//   markdownText - The markdown string to extract links from
//   options (optional) - An object specifying additional settings
//     - ignorePatterns (optional) - An array of objects holding regular expressions to skip link checking
//     - replacementPatterns (optional) - An array of objects holding regular expressions for link replacements
//     - baseUrl (optional) - A string specifying the base URL to prefix to URLs that start with '/'
// Returns:
//   An object with:
//     - links - An array of MDAST nodes that represent links, definitions, and images
//     - anchorCount - The number of headings
//     - anchors - A set of the anchors that links can point to
// See https://github.com/syntax-tree/mdast for more information on the types of MDAST nodes
//

function extractMarkdownHyperlinks(markdownText, options) {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdownText)

  const { isDisabled } = getDisabledLines(tree, markdownText)

  const links = []
  let anchorCount = 0
  visit(tree, ['link', 'definition', 'image', 'heading'], (node) => {
    if (node.type === 'heading') {
      anchorCount++
    } else if (
      !node.position?.start?.line ||
      !isDisabled(node.position.start.line)
    ) {
      links.push(node)
    }
  })
  return {
    links: doReplacements(links, options),
    anchorCount,
    anchors: getAnchors(tree),
  }
}

export { extractMarkdownHyperlinks }
