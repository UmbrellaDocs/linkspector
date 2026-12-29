import { visit } from 'unist-util-visit'
import GithubSlugger from 'github-slugger'

/**
 * Collects the anchors that links can point to in a Markdown document: heading
 * IDs, as GitHub generates them, and `id` and `name` attributes in HTML.
 *
 * @param {Object} tree - The MDAST tree of the document.
 * @returns {Set<string>} The anchors, without the leading `#`.
 */
function getAnchors(tree) {
  const slugger = new GithubSlugger()
  const anchors = new Set()

  visit(tree, ['heading', 'html'], (node) => {
    if (node.type === 'heading') {
      const firstChild = node.children[0]
      const headingId =
        firstChild?.type === 'html'
          ? firstChild.value.match(/name="(.+?)"/)?.[1]
          : firstChild?.value?.includes('{#')
            ? firstChild.value.match(/{#(.+?)}/)?.[1]
            : slugger.slug(getText(node))
      anchors.add(headingId)
    } else {
      // Match id attribute on any HTML element (a, span, div, etc.)
      // including self-closing tags like <span id="foo"/>
      const idMatch = node.value.match(/<\w+\s+[^>]*?id="(.+?)"[^>]*?\/?>/)
      if (idMatch) {
        anchors.add(idMatch[1])
      }
      // Also match name attribute on <a> tags
      const nameMatch = node.value.match(/<a\s+[^>]*?name="(.+?)"[^>]*?\/?>/)
      if (nameMatch) {
        anchors.add(nameMatch[1])
      }
    }
  })

  return anchors
}

function getText(node) {
  /**
   * Get the text content of a node.
   * @param {Object} node - The node object.
   * @returns {string} The text content of the node.
   */
  if (
    node.type === 'text' ||
    node.type === 'inlineCode' ||
    node.type === 'image'
  ) {
    return node.type === 'image' ? node.alt : node.value
  }

  if (Array.isArray(node.children)) {
    return node.children.map(getText).join('')
  }

  return ''
}

export { getAnchors }
