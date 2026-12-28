import { execSync } from 'child_process'
import { readFileSync } from 'fs'
import path from 'path'
import { load as yamlLoad } from 'js-yaml'
import { validateConfig } from './lib/validate-config.js'
import { prepareFilesList } from './lib/prepare-file-list.js'
import { MarkdownFiles } from './lib/markdown-files.js'
import { extractAsciiDocLinks } from './lib/extract-asciidoc-comprehensive.js'
import { getUniqueLinks } from './lib/get-unique-links.js'
import { checkHyperlinks, createUrlChecker } from './lib/batch-check-links.js'
import { updateLinkStatusObj } from './lib/update-linkstatus-obj.js'

// Function to replace placeholders with environment variables
function replaceEnvVariables(config) {
  const configString = JSON.stringify(config)
  const replacedConfigString = configString.replace(
    /\$\{(\w+)\}/g,
    (_, name) => process.env[name] || ''
  )
  return JSON.parse(replacedConfigString)
}

// Function to check if git is installed
function isGitInstalled() {
  try {
    execSync('git --version', { stdio: 'ignore' })
    return true
  } catch (error) {
    return false
  }
}

// Number of files to process at the same time
const FILE_CONCURRENCY = 20

// Run fn on up to `limit` items at a time, and yield the results in the order
// of the items. A slow item doesn't stop the items after it from starting.
async function* mapInOrder(items, limit, fn) {
  const results = items.map(() => Promise.withResolvers())
  // The loop below reports a failure when it gets to it
  results.forEach(({ promise }) => promise.catch(() => {}))

  let next = 0
  let stopped = false
  async function work() {
    while (!stopped && next < items.length) {
      const index = next++
      try {
        results[index].resolve(await fn(items[index]))
      } catch (error) {
        results[index].reject(error)
      }
    }
  }
  for (let i = 0; i < limit; i++) work()

  try {
    for (let i = 0; i < results.length; i++) {
      const result = await results[i].promise
      results[i] = null // Let go of results that have been used
      yield result
    }
  } finally {
    stopped = true
  }
}

// Process a single file and return its results
async function processFile(file, config, urlChecker, markdownFiles) {
  const relativeFilePath = path.relative(process.cwd(), file)
  const fileExtension = path.extname(file).substring(1).toLowerCase()

  let astNodes
  let anchorCount = 0

  if (
    ['asciidoc', 'adoc', 'asc'].includes(fileExtension) &&
    config.fileExtensions &&
    config.fileExtensions.includes(fileExtension)
  ) {
    const extracted = await extractAsciiDocLinks(file, config)
    astNodes = extracted.links
    anchorCount = extracted.anchorCount
  } else {
    const extracted = await markdownFiles.load(file)
    astNodes = extracted.links
    anchorCount = extracted.anchorCount
  }

  const uniqueLinks = getUniqueLinks(astNodes)

  const linkStatus = await checkHyperlinks(
    uniqueLinks,
    { ...config, urlChecker, markdownFiles },
    file
  )

  const updatedLinkStatus = updateLinkStatusObj(astNodes, linkStatus)

  return {
    file: relativeFilePath,
    result: updatedLinkStatus,
    anchorCount,
  }
}

export async function* linkspector(configFile, cmd) {
  //Use default configuration if no config file is specified
  let config = {}
  let defaultConfig = {
    dirs: ['.'],
    useGitIgnore: true,
  }

  try {
    let configContent = readFileSync(configFile, 'utf8')
    // parse configFile
    // Check if the YAML content is empty
    if (!configContent.trim()) {
      if (!cmd.json) {
        console.log('Configuration file is empty. Using default configuration.')
      }
      config = defaultConfig
    } else {
      // Parse the YAML content
      config = yamlLoad(configContent)

      // Check if the parsed YAML object is null or lacks properties
      if (config === null || Object.keys(config).length === 0) {
        if (!cmd.json) {
          console.log(
            'Configuration file has no valid settings. Using default configuration.'
          )
        }
        config = defaultConfig
      } else {
        // Replace environment variables in the configuration
        config = replaceEnvVariables(config)

        try {
          const isValid = await validateConfig(config)
          if (!isValid) {
            console.error('Validation failed!')
            process.exit(1)
          }
        } catch (error) {
          console.error(`💥 Error: Please check your configuration file.`)
          process.exit(1)
        }
      }
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (!cmd.json) {
        console.log(
          'Configuration file not found. Using default configuration.'
        )
      }
      config = defaultConfig
    } else {
      throw new Error(err)
    }
  }

  // Merge CLI flag for archived repo checking
  if (cmd.checkArchived) {
    config.checkGithubArchived = true
  }

  // Prepare the list of files to check
  let filesToCheck = prepareFilesList(config)

  // Convert all paths in filesToCheck to relative paths
  filesToCheck = filesToCheck.map((file) => path.relative(process.cwd(), file))

  // Check if only modified files should be checked
  if (config.modifiedFilesOnly) {
    // Check if git is installed
    if (!isGitInstalled()) {
      console.error(
        'Error: Git is not installed or not found in the system path.'
      )
      process.exit(1)
    }

    // Get the list of modified files from the last git commit
    const modifiedFiles = execSync('git diff --name-only HEAD HEAD~1', {
      encoding: 'utf8',
    }).split('\n')

    // Filter out files that are not in the list of files to check or do not have the correct extension
    const modifiedFilesToCheck = modifiedFiles.filter((file) => {
      const fileExtension = path.extname(file).substring(1).toLowerCase()
      return (
        filesToCheck.includes(file) &&
        (config.fileExtensions || ['md']).includes(fileExtension)
      )
    })

    // If no modified files are in the list of files to check, exit with a message
    if (modifiedFilesToCheck.length === 0) {
      if (cmd.json) {
        console.log('{}')
      } else {
        console.log(
          'No modified files to check, skipping checking. To enable checking all files set modifiedFilesOnly: false and rerun the check.'
        )
      }
      process.exit(0)
    }

    // Otherwise, only check the modified files
    filesToCheck = modifiedFilesToCheck
  }

  // Shared by all files, so that each URL is requested once and each Markdown
  // file is parsed once
  const urlChecker = createUrlChecker(config)
  const markdownFiles = new MarkdownFiles(config, filesToCheck)

  try {
    // Yield metadata so consumers know total file count upfront
    yield { type: 'meta', totalFiles: filesToCheck.length }

    const results = mapInOrder(filesToCheck, FILE_CONCURRENCY, (file) =>
      processFile(file, config, urlChecker, markdownFiles)
    )
    for await (const result of results) {
      yield {
        type: 'file',
        file: result.file,
        result: result.result,
        anchorCount: result.anchorCount,
      }
    }
  } finally {
    await Promise.all([urlChecker.close(), markdownFiles.close()])
  }
}
