#!/usr/bin/env node

/**
 * Builds the Markdown parser in parser/ and writes it to
 * lib/markdown-parser-wasm.js. Commit the result, so that installing
 * Linkspector doesn't need Rust.
 *
 * The WebAssembly is stored as text in a JavaScript file, so that the
 * standalone binaries can bundle it like any other module.
 *
 * Usage:
 *   npm run build:parser
 *   node scripts/build-parser.mjs --check   # Only checks the committed file
 *
 * Requires rustup (https://rustup.rs). It installs the version of Rust in
 * parser/rust-toolchain.toml.
 */

import { execFileSync } from 'child_process'
import { readdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { brotliCompressSync, brotliDecompressSync, constants } from 'zlib'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const PARSER = path.join(ROOT, 'parser')
const TARGET = 'wasm32-unknown-unknown'
const OUTPUT = path.join(ROOT, 'lib', 'markdown-parser-wasm.js')
const LICENSES = path.join(ROOT, 'lib', 'markdown-parser-licenses.txt')

function cargo(args, env = {}) {
  return execFileSync('cargo', args, {
    cwd: PARSER,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

// Keep local paths out of the result, so that everyone gets the same bytes
const cargoHome = process.env.CARGO_HOME || path.join(homedir(), '.cargo')
const targetDir = path.join(PARSER, 'target')
cargo(['build', '--release', '--locked', '--target', TARGET], {
  CARGO_TARGET_DIR: targetDir,
  CARGO_ENCODED_RUSTFLAGS: [
    `--remap-path-prefix=${cargoHome}=cargo`,
    `--remap-path-prefix=${PARSER}=parser`,
    // The default stack is 1 MiB
    '-Clink-arg=-zstack-size=8388608',
  ].join('\x1f'),
})

const wasm = readFileSync(
  path.join(targetDir, TARGET, 'release', 'linkspector_parser.wasm')
)
const compressed = brotliCompressSync(wasm, {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
    [constants.BROTLI_PARAM_SIZE_HINT]: wasm.length,
  },
})

// The build gives the same bytes on every computer, so CI can check that the
// committed parser is up to date
if (process.argv.includes('--check')) {
  const committed = await import(pathToFileURL(OUTPUT))
  if (
    !brotliDecompressSync(Buffer.from(committed.default, 'base64')).equals(wasm)
  ) {
    console.error(
      'lib/markdown-parser-wasm.js is not up to date. Run `npm run build:parser`.'
    )
    process.exit(1)
  }
  console.log('lib/markdown-parser-wasm.js is up to date.')
  process.exit()
}

writeFileSync(
  OUTPUT,
  [
    '// Built from parser/ by `npm run build:parser`. Do not edit.',
    '// WebAssembly, compressed with Brotli, in Base64.',
    'export default',
    `  '${compressed.toString('base64')}'`,
    '',
  ]
    .join('\n')
    .replace('default\n  ', 'default ')
)

// The licenses of the libraries that are part of the result
const metadata = JSON.parse(
  cargo([
    'metadata',
    '--format-version=1',
    '--locked',
    `--filter-platform=${TARGET}`,
  ])
)
const packages = new Map(metadata.packages.map((item) => [item.id, item]))
const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]))
const included = new Set()
const queue = [metadata.resolve.root]
while (queue.length > 0) {
  const id = queue.pop()
  if (included.has(id)) continue
  included.add(id)
  for (const { pkg, dep_kinds: kinds } of nodes.get(id).deps) {
    // Leave out what only runs when a library is built or tested
    const isMacro = packages
      .get(pkg)
      .targets.some(({ kind }) => kind.includes('proc-macro'))
    if (!isMacro && kinds.some(({ kind }) => kind === null)) queue.push(pkg)
  }
}
included.delete(metadata.resolve.root)

// Comrak's build script copies the data in this library into Comrak
const entities = metadata.packages.find(({ name }) => name === 'entities')
included.add(entities.id)

const sections = [...included]
  .map((id) => packages.get(id))
  .sort((a, b) => (a.name < b.name ? -1 : 1))
  .map(({ name, version, license, repository, manifest_path: manifest }) => {
    const folder = path.dirname(manifest)
    const files = readdirSync(folder)
      .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
      .sort()
    // Use the MIT license where there is a choice of licenses
    const texts = files
      .filter(
        (file) =>
          !/apache|zlib/i.test(file) || !files.some((name) => /mit/i.test(name))
      )
      .map((file) => readFileSync(path.join(folder, file), 'utf8').trim())
    return [
      `${name} ${version} (${license})`,
      repository ?? '',
      '',
      texts.join('\n\n') || `License: ${license}`,
    ].join('\n')
  })
writeFileSync(
  LICENSES,
  ['markdown-parser-wasm.js includes these libraries.', ...sections, '']
    .join(`\n\n${'-'.repeat(80)}\n\n`)
    .trimEnd() + '\n'
)

console.log(
  `Built the parser: ${Math.round(wasm.length / 1024)} KiB, ${Math.round(compressed.length / 1024)} KiB compressed`
)
