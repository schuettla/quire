#!/usr/bin/env node
// Download the PDFium shared library used for PDF rendering into
// src-tauri/resources/. Windows ships the library in the repository; macOS and
// Linux fetch the matching build from bblanchon/pdfium-binaries (the same
// source as the bundled Windows DLL).
//
// Usage:
//   node scripts/fetch-pdfium.mjs
//   node scripts/fetch-pdfium.mjs --platform mac --arch arm64
//
// --platform accepts win | windows | mac | macos | darwin | linux
// --arch accepts x64 | amd64 | arm64 | aarch64

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = path.join(ROOT, 'src-tauri', 'resources', 'pdfium-VERSION.txt');
const OUT_DIR = path.join(ROOT, 'src-tauri', 'resources');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--platform' || key === '--arch') {
      const value = argv[++i];
      if (!value) throw new Error(`Missing value for ${key}`);
      args[key.slice(2)] = value;
    } else if (key === '--help' || key === '-h') {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${key}`);
    }
  }
  return args;
}

function normalizePlatform(value) {
  switch (value) {
    case 'win':
    case 'win32':
    case 'windows':
      return 'win';
    case 'mac':
    case 'macos':
    case 'darwin':
      return 'mac';
    case 'linux':
      return 'linux';
    default:
      throw new Error(`Unsupported platform "${value}" (expected win, mac or linux)`);
  }
}

function normalizeArch(value) {
  switch (value) {
    case 'x64':
    case 'amd64':
    case 'x86_64':
      return 'x64';
    case 'arm64':
    case 'aarch64':
      return 'arm64';
    default:
      throw new Error(`Unsupported architecture "${value}" (expected x64 or arm64)`);
  }
}

function readChromiumBuild() {
  const version = readFileSync(VERSION_FILE, 'utf8');
  const match = /^BUILD=(\d+)\s*$/m.exec(version);
  if (!match) {
    throw new Error(`Could not find BUILD=<number> in ${VERSION_FILE}`);
  }
  return match[1];
}

async function download(url, destination) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status} ${res.statusText}): ${url}`);
  }
  const { Readable } = await import('node:stream');
  const { pipeline } = await import('node:stream/promises');
  const { createWriteStream } = await import('node:fs');
  await pipeline(Readable.fromWeb(res.body), createWriteStream(destination));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: node scripts/fetch-pdfium.mjs [--platform win|mac|linux] [--arch x64|arm64]',
    );
    return;
  }

  const platform = normalizePlatform(args.platform ?? process.platform);
  const arch = normalizeArch(args.arch ?? process.arch);
  const build = readChromiumBuild();

  const asset = `pdfium-${platform}-${arch}.tgz`;
  const url = `https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/${build}/${asset}`;
  const libraryName =
    platform === 'win' ? 'pdfium.dll' : platform === 'mac' ? 'libpdfium.dylib' : 'libpdfium.so';
  const archiveLibrary =
    platform === 'win' ? `bin/${libraryName}` : `lib/${libraryName}`;
  const destination = path.join(OUT_DIR, libraryName);

  console.log(`Fetching PDFium ${build} for ${platform}-${arch}`);
  console.log(`  ${url}`);

  const workDir = mkdtempSync(path.join(tmpdir(), 'quire-pdfium-'));
  try {
    const archivePath = path.join(workDir, asset);
    await download(url, archivePath);

    const extractDir = path.join(workDir, 'extract');
    mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'inherit' });

    const extracted = path.join(extractDir, ...archiveLibrary.split('/'));
    if (!existsSync(extracted)) {
      throw new Error(`The archive did not contain ${archiveLibrary}`);
    }

    mkdirSync(OUT_DIR, { recursive: true });
    copyFileSync(extracted, destination);
    console.log(`Installed ${path.relative(ROOT, destination)}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`pdfium fetch failed: ${error.message}`);
  process.exit(1);
});
