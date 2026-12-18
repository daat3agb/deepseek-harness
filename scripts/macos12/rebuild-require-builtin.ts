/**
 * Build a macOS 11.0+ (Monterey 12.7.6 compatible) darwin-x64 N-API v9 binary of
 * `node-addon-require-builtin` with Electron 43.x (Node 24 + V8 15.0) fingerprint support.
 *
 * Usage on macOS:
 *   pnpm exec tsx scripts/macos12/rebuild-require-builtin.ts --out /tmp/darwin-x64-napi-v9.node [--electron /path/to/Electron]
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const UPSTREAM_REPO = 'https://github.com/deepseek-ai/dsh-node-addon-require-builtin.git'
const TARGET_MIN_MACOS = '11.0'

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    electron: { type: 'string' },
  },
  allowPositionals: false,
})

if (process.platform !== 'darwin') {
  throw new Error('rebuild-require-builtin: must run on macOS (darwin)')
}
if (!values.out) {
  throw new Error('Usage: tsx scripts/macos12/rebuild-require-builtin.ts --out <output.node> [--electron <Electron binary>]')
}

const outPath = resolve(values.out)
const scratch = mkdtempSync(join(tmpdir(), 'dsh-macos12-narb-'))

function run(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

try {
  const repoDir = join(scratch, 'repo')
  console.log(`Cloning ${UPSTREAM_REPO} into ${repoDir}...`)
  execFileSync('git', ['clone', '--depth', '1', UPSTREAM_REPO, repoDir], { stdio: 'inherit' })

  // Patch runtime_profile.cc to accept all Electron 43.x patch releases (Node 24 + V8 15.0.x-electron.x).
  const profilePath = join(repoDir, 'packages/native/src/runtime_context/runtime_profile.cc')
  const originalProfile = readFileSync(profilePath, 'utf8')
  const anchor = '  std::string message = "unsupported Electron runtime fingerprint: Node ";'
  if (!originalProfile.includes(anchor)) {
    throw new Error(`rebuild-require-builtin: could not locate Electron profile fallback anchor in ${profilePath}`)
  }
  const electron43Patch = [
    '  // macOS 12 Monterey compatibility: Electron 43.x patch releases (e.g. 43.10.1)',
    '  // embed Node 24.x with V8 15.0.x-electron.x and use the same tagged default tag 0.',
    '  if (fingerprint.node_major == 24 &&',
    '      fingerprint.v8_version.rfind("15.0.", 0) == 0 &&',
    '      IsElectronV8Version(fingerprint.v8_version)) {',
    '    return Result<NapiRuntimeProfile>::Ok(NapiRuntimeProfile(',
    '        EmbedderDataAbi::kTagged,',
    '        kElectronEmbedderDataTag,',
    '        "electron-43.x tagged default=0"));',
    '  }',
    '',
    anchor,
  ].join('\n')
  writeFileSync(profilePath, originalProfile.replace(anchor, electron43Patch), 'utf8')

  // Fetch node-addon-api C++ headers into a clean temp directory without running build scripts.
  const headersDir = join(scratch, 'headers')
  mkdirSync(headersDir, { recursive: true })
  writeFileSync(join(headersDir, 'package.json'), '{"name":"narb-headers","private":true}\n')
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', 'node-addon-api@8.7.0'], {
    cwd: headersDir,
    stdio: 'inherit',
  })

  const nodeAddonApiInclude = join(headersDir, 'node_modules/node-addon-api')
  const nodeIncludeCandidates = [
    process.env.DSH_NODE_INCLUDE,
    join(dirname(process.execPath), '..', 'include', 'node'),
    resolve(import.meta.dirname, '../../apps/desktop/node_modules/node-api-headers/include'),
  ].filter((candidate): candidate is string => candidate !== undefined)
  const nodeInclude = nodeIncludeCandidates.find(dir => existsSync(join(dir, 'node_api.h')))
  if (!nodeInclude) {
    throw new Error(`rebuild-require-builtin: could not find node_api.h in ${nodeIncludeCandidates.join(', ')}`)
  }

  const nativeSrc = join(repoDir, 'packages/native/src')
  const sources = [
    'node_api_addon.cc',
    'debug_trace.cc',
    'native_types.cc',
    'runtime_symbol.cc',
    'require_builtin_probe.cc',
    'runtime_context/helper.cc',
    'runtime_context/platform.cc',
    'runtime_context/darwin_arm64.cc',
    'runtime_context/darwin_x64.cc',
    'runtime_context/linux_arm64.cc',
    'runtime_context/linux_x64.cc',
    'runtime_context/win32_arm64.cc',
    'runtime_context/win32_x64.cc',
    'runtime_context/win32_ia32.cc',
    'runtime_context/embedder_data.cc',
    'runtime_context/runtime_profile.cc',
    'runtime_context/runtime_profile_napi.cc',
    'runtime_probe/helper.cc',
    'runtime_probe/platform.cc',
    'runtime_probe/getter_decoder.cc',
    'runtime_probe/posix.cc',
    'runtime_probe/win32_common.cc',
    'runtime_probe/darwin_arm64.cc',
    'runtime_probe/darwin_x64.cc',
    'runtime_probe/linux_arm64.cc',
    'runtime_probe/linux_x64.cc',
    'runtime_probe/win32_arm64.cc',
    'runtime_probe/win32_x64.cc',
    'runtime_probe/win32_ia32.cc',
    'runtime_compat_napi.cc',
  ].map(rel => join(nativeSrc, rel))

  const built = join(scratch, 'darwin-x64-napi-v9.node')
  const clangArgs = [
    '-arch', 'x86_64',
    `-mmacosx-version-min=${TARGET_MIN_MACOS}`,
    '-bundle',
    '-undefined', 'dynamic_lookup',
    '-std=c++17',
    '-O2',
    '-Wall',
    '-Wextra',
    '-Wno-unused-parameter',
    '-Wno-cast-function-type-mismatch',
    '-fno-exceptions',
    '-fvisibility=hidden',
    '-DNAPI_VERSION=9',
    '-DNARB_BACKEND=1',
    '-DNARB_PRODUCT=1',
    '-DNODE_ADDON_API_DISABLE_CPP_EXCEPTIONS',
    '-DNODE_GYP_MODULE_NAME=require_builtin',
    '-I', nodeInclude,
    '-I', nodeAddonApiInclude,
    ...sources,
    '-o', built,
  ]

  console.log(`Compiling darwin-x64 N-API v9 addon targeting macOS ${TARGET_MIN_MACOS}...`)
  execFileSync('clang++', clangArgs, { cwd: repoDir, stdio: 'inherit' })
  execFileSync('codesign', ['--force', '--sign', '-', built], { stdio: 'inherit' })

  const lipoOut = run('/usr/bin/lipo', ['-info', built], scratch).trim()
  console.log(`lipo: ${lipoOut}`)
  if (!lipoOut.includes('x86_64')) {
    throw new Error(`rebuild-require-builtin: expected x86_64 binary, got: ${lipoOut}`)
  }
  const otoolOut = run('/usr/bin/otool', ['-l', built], scratch)
  const minosMatch = /cmd LC_BUILD_VERSION[\s\S]*?minos ([\d.]+)/u.exec(otoolOut)
    ?? /cmd LC_VERSION_MIN_MACOSX[\s\S]*?version ([\d.]+)/u.exec(otoolOut)
  const minos = minosMatch?.[1]
  if (!minos) {
    throw new Error('rebuild-require-builtin: could not read macOS minimum deployment version from otool -l')
  }
  console.log(`otool minos: ${minos}`)
  const major = Number(minos.split('.')[0])
  if (!Number.isFinite(major) || major > 12) {
    throw new Error(`rebuild-require-builtin: minos ${minos} exceeds macOS 12`)
  }

  // Smoke-test loading the addon under host Node (if x64) and optional Electron binary.
  const smokeScript = `
    const addon = require(${JSON.stringify(built)});
    const esm = addon.requireBuiltin('internal/modules/esm/loader');
    const realm = addon.requireBuiltin('internal/bootstrap/realm');
    if (typeof esm.getOrInitializeCascadedLoader !== 'function' || typeof realm.internalBinding !== 'function') {
      throw new Error('unexpected internal module exports');
    }
    console.log('smoke ok:', process.versions.node, process.versions.electron || 'node', process.versions.v8);
  `
  if (process.arch === 'x64') {
    execFileSync(process.execPath, ['-e', smokeScript], { stdio: 'inherit' })
  }
  if (values.electron) {
    execFileSync(values.electron, ['-e', smokeScript], {
      stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
  }

  mkdirSync(dirname(outPath), { recursive: true })
  copyFileSync(built, outPath)
  console.log(`Wrote macOS 12 compatible addon -> ${outPath}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
