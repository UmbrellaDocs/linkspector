import fs from 'fs'
import path from 'path'

/**
 * Checks if a file and a section within the file exist.
 *
 * @param {Object} link - The link object.
 * @param {string} file - The current file path.
 * @param {MarkdownFiles} markdownFiles - The parsed Markdown files of this run.
 * @returns {Promise<Object>} An object containing the status code, status message, and error message (if any).
 */

async function checkFileExistence(link, file, markdownFiles) {
  // Initialize status code, status message, and error message
  let statusCode = '200'
  let status = 'alive'
  let errorMessage = ''

  try {
    // Split the URL into the file part and the section part
    const [urlWithoutSection = '', sectionId = null] = link.url.split('#')

    // Determine the file path
    const filePath = urlWithoutSection.startsWith('/')
      ? path.join(process.cwd(), urlWithoutSection)
      : urlWithoutSection === '' || urlWithoutSection === path.basename(file)
        ? file
        : path.resolve(path.dirname(file), urlWithoutSection)

    // Check if the file exists
    if (!fs.existsSync(filePath)) {
      statusCode = '404'
      status = 'error'
      errorMessage = `Cannot find: ${link.url}`
    } else if (sectionId) {
      // If the file exists and there's a section part in the URL, check if the section exists
      // Check if the section ID is a line reference (e.g., L20 or L23-L50)
      const lineReferenceMatch = sectionId.match(/^L(\d+)(?:-L(\d+))?$/)

      if (lineReferenceMatch) {
        // Count the total number of lines in the file
        const mdContent = fs.readFileSync(filePath, 'utf8')
        const totalLineCount = mdContent.split('\n').length

        // Extract line numbers from the reference
        const startLine = parseInt(lineReferenceMatch[1], 10)
        const endLine = lineReferenceMatch[2]
          ? parseInt(lineReferenceMatch[2], 10)
          : startLine

        // Check if the referenced line(s) are within the file's line count
        if (endLine > totalLineCount) {
          statusCode = '404'
          status = 'error'
          errorMessage = `Cannot find Line ${endLine} in file: ${filePath}. File has ${totalLineCount} lines.`
        }
      } else {
        const { anchors } = await markdownFiles.load(filePath)

        // Decode the section ID from the URL
        const decodedSectionId = decodeURIComponent(sectionId)

        // Check if the section exists
        if (!anchors.has(decodedSectionId)) {
          statusCode = '404'
          status = 'error'
          errorMessage = `Cannot find section: #${sectionId} in file: ${filePath}.`
        }
      }
    }
  } catch (err) {
    console.error(`Error in checking if file ${link.url} exist! ${err}`)
  }

  // Return the status code, status message, and error message
  return { statusCode, status, errorMessage }
}

export { checkFileExistence }
