// Packs one release tag into .release/AstraLayering-<tag>-portable.zip (default)
// or .release/AstraLayering-<tag>-full-<platform>.zip (with bundled platform runtimes).
// The tag is the version: package.json at that tag must carry the same number, and the archive
// is taken from the tagged commit (not the working tree), with .gitattributes export-ignore applied.
// The tagged Requiem archive is placed in .run/black-pink-doll for the default workbench directory.
//   pnpm release:pack                                      -> portable zip for v<package.json version>
//   pnpm release:pack v0.1.0                               -> portable zip for v0.1.0
//   pnpm release:pack --variant full --platform darwin-arm64 v0.1.0
import { chromiumFiles, playwrightVersion } from '../.agents/skills/live2d-maker/shared/chromium.ts';
import { modelFiles } from '../.agents/skills/live2d-maker/shared/upscale-model.ts';
import { tag as gitTag, gitReleases } from '../.agents/skills/live2d-maker/shared/git-release.ts';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const SUPPORTED_PLATFORMS = Object.freeze([
  'darwin-arm64',
  'darwin-x64',
  'win32-x64',
  'linux-x64',
  'linux-arm64',
]);

const DATA_PATH_SEGMENTS = ['.agents', 'skills', 'live2d-maker', 'data'];

function isExcludedDataName(name) {
  return name === '.tmp' || name.endsWith('.tmp')
    || name === '.lock' || name.endsWith('.lock')
    || name === '__pycache__' || name.endsWith('.pyc')
    || name === '.DS_Store'
    || name === 'build.log';
}

function requiredRuntimeSpecs(platform) {
  const isWin = platform.startsWith('win32-');
  const isLinux = platform.startsWith('linux-');
  return [
    {
      tool: 'python',
      required: true,
      requiredPaths: isWin ? ['python.exe', 'python3.exe'] : ['bin/python3', 'bin/python'],
    },
    {
      tool: 'ffmpeg',
      required: true,
      requiredPaths: [isWin ? 'ffmpeg.exe' : 'ffmpeg', 'LICENSES.txt'],
    },
    {
      tool: 'upscayl',
      required: !isLinux,
      requiredPaths: isWin ? ['upscayl-bin.exe', 'vcomp140.dll', 'LICENSE', 'ready.json'] : ['upscayl-bin', 'LICENSE', 'ready.json'],
    },
    {
      tool: 'git',
      required: true,
      version: gitTag,
      requiredPaths: [isWin ? 'cmd/git.exe' : 'bin/git', 'distribution.json', 'LICENSE.txt'],
    },
    {
      tool: 'chromium',
      required: true,
      version: playwrightVersion,
      requiredPaths: chromiumFiles(platform),
    },
    ...(isLinux ? [] : [{
      tool: 'upscayl',
      directory: 'models',
      required: true,
      requiredPaths: modelFiles.map(file => file.name),
    }]),
  ];
}

function collectRuntimeDir(baseDir) {
  const files = [];
  const symlinks = [];

  function walk(absDir, relPrefix) {
    const entries = readdirSync(absDir);
    entries.sort();
    for (const name of entries) {
      if (isExcludedDataName(name)) continue;
      const absPath = join(absDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const stat = lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        symlinks.push({ relPath, target: readlinkSync(absPath) });
      } else if (stat.isDirectory()) {
        walk(absPath, relPath);
      } else if (stat.isFile()) {
        files.push({
          relPath,
          absPath,
          mode: (stat.mode & 0o111) !== 0 || /\.(exe|cmd|bat)$/i.test(name) ? '100755' : '100644',
        });
      }
    }
  }

  walk(baseDir, '');
  return { files, symlinks };
}

function hashRegularFiles(gitExec, fileEntries) {
  const hashes = new Map();
  let chunk = [];
  let chunkChars = 0;

  const flush = () => {
    if (chunk.length === 0) return;
    const stdout = gitExec(['hash-object', '-w', '--no-filters', '--', ...chunk.map(item => item.absPath)]);
    const shas = stdout.split(/\r?\n/).filter(Boolean);
    if (shas.length !== chunk.length) {
      throw new Error(`git hash-object 返回数量不匹配：预期 ${chunk.length}，实际 ${shas.length}`);
    }
    for (let i = 0; i < chunk.length; i++) {
      hashes.set(chunk[i].absPath, shas[i]);
    }
    chunk = [];
    chunkChars = 0;
  };

  for (const item of fileEntries) {
    const len = item.absPath.length + 1;
    if (chunk.length >= 100 || (chunk.length > 0 && chunkChars + len > 16_000)) flush();
    chunk.push(item);
    chunkChars += len;
  }
  flush();
  return hashes;
}

function buildTreeFromRelEntries(writeTree, relEntries) {
  const rootNode = { files: [], dirs: new Map() };
  for (const entry of relEntries) {
    const parts = entry.relPath.split('/');
    let node = rootNode;
    for (let i = 0; i < parts.length - 1; i++) {
      let next = node.dirs.get(parts[i]);
      if (!next) {
        next = { files: [], dirs: new Map() };
        node.dirs.set(parts[i], next);
      }
      node = next;
    }
    node.files.push({ name: parts[parts.length - 1], mode: entry.mode, sha: entry.sha });
  }

  function materialize(node) {
    const treeEntries = [];
    for (const file of node.files) {
      treeEntries.push(`${file.mode} blob ${file.sha}\t${file.name}`);
    }
    for (const [dirName, child] of node.dirs.entries()) {
      const childSha = materialize(child);
      if (childSha) treeEntries.push(`040000 tree ${childSha}\t${dirName}`);
    }
    if (treeEntries.length === 0) return null;
    return writeTree(treeEntries);
  }

  return materialize(rootNode);
}

function replaceTreeEntry(gitExec, writeTree, parentTreeSha, segments, childTreeSha) {
  const [head, ...rest] = segments;
  const entries = gitExec(['ls-tree', '-z', parentTreeSha]).split('\0').filter(Boolean);
  if (rest.length === 0) {
    const kept = entries.filter(entry => entry.slice(entry.indexOf('\t') + 1) !== head);
    return writeTree([...kept, `040000 tree ${childTreeSha}\t${head}`]);
  }
  const match = entries.find(entry => entry.slice(entry.indexOf('\t') + 1) === head);
  if (!match) throw new Error(`标签树中缺少目录 ${head}`);
  const [meta] = match.split('\t');
  const [mode, type, sha] = meta.split(' ');
  if (type !== 'tree') throw new Error(`标签树中的 ${head} 不是目录（${mode} ${type}）`);
  const updatedChild = replaceTreeEntry(gitExec, writeTree, sha, rest, childTreeSha);
  const kept = entries.filter(entry => entry.slice(entry.indexOf('\t') + 1) !== head);
  return writeTree([...kept, `040000 tree ${updatedChild}\t${head}`]);
}

function readExact(fd, buffer, position) {
  let offset = 0;
  while (offset < buffer.length) {
    const bytes = readSync(fd, buffer, offset, buffer.length - offset, position + offset);
    if (bytes <= 0) throw new Error('读取 ZIP 文件意外到达文件末尾');
    offset += bytes;
  }
  return buffer;
}

// Reads ZIP Central Directory entries (supports standard ZIP and ZIP64) without loading the entire archive.
export function readZipEntries(zipPath) {
  const fd = openSync(zipPath, 'r');
  try {
    const fileSize = fstatSync(fd).size;
    if (fileSize < 22) throw new Error(`无效的 ZIP 文件：${zipPath}`);
    const tailLen = Math.min(fileSize, 65_557);
    const tailPos = fileSize - tailLen;
    const tail = readExact(fd, Buffer.alloc(tailLen), tailPos);

    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailLen) {
          eocdPos = i;
          break;
        }
      }
    }
    if (eocdPos < 0) throw new Error(`ZIP 缺少中央目录结束记录：${zipPath}`);

    let cdSize = tail.readUInt32LE(eocdPos + 12);
    let cdOffset = tail.readUInt32LE(eocdPos + 16);

    if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = eocdPos - 20;
      if (locatorPos < 0 || tail.readUInt32LE(locatorPos) !== 0x07064b50) {
        throw new Error(`ZIP64 缺少中央目录定位记录：${zipPath}`);
      }
      const z64Offset = Number(tail.readBigUInt64LE(locatorPos + 8));
      const z64 = readExact(fd, Buffer.alloc(56), z64Offset);
      if (z64.readUInt32LE(0) !== 0x06064b50) {
        throw new Error(`ZIP64 中央目录记录签名无效：${zipPath}`);
      }
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    const cdBuf = readExact(fd, Buffer.alloc(cdSize), cdOffset);
    const entries = [];
    let pos = 0;
    while (pos < cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error(`ZIP 中央目录记录签名无效（偏移 ${pos}）`);
      }
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const mode = cdBuf.readUInt32LE(pos + 38) >>> 16;
      const name = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      entries.push({ name, mode });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

// Use the platform extractor on the same Git ZIPs in CI and in the offline runtime check.
export function extractRelease(zip, directory) {
  if (process.platform === 'win32') {
    // GNU tar treats drive letters as hosts, and Windows tar can skip UTF-8 paths.
    execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:ASTRA_ZIP, $env:ASTRA_DEST, [System.Text.Encoding]::UTF8)',
    ], { env: { ...process.env, ASTRA_ZIP: zip, ASTRA_DEST: directory } });
  } else if (process.platform === 'darwin') {
    // macOS unzip misreads Chinese prompt names even in a UTF-8 locale.
    execFileSync('/usr/bin/ditto', ['-x', '-k', zip, directory]);
  } else {
    execFileSync('unzip', ['-q', zip, '-d', directory]);
  }
}

export function packRelease({
  root = dirname(dirname(fileURLToPath(import.meta.url))),
  tag,
  variant = 'portable',
  platform,
  dataRoot,
  gitCommand = 'git',
} = {}) {
  if (variant !== 'portable' && variant !== 'full') {
    throw new Error(`不支持的发布变体：${variant}（仅支持 portable 或 full）`);
  }
  const targetPlatform = variant === 'full' ? (platform ?? `${process.platform}-${process.arch}`) : undefined;
  if (variant === 'full' && !SUPPORTED_PLATFORMS.includes(targetPlatform)) {
    throw new Error(`不支持的完整版平台：${targetPlatform}（支持：${SUPPORTED_PLATFORMS.join(', ')}）`);
  }

  const gitRead = (...args) => execFileSync(gitCommand, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
  tag ??= 'v' + JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`发布标签必须是 vX.Y.Z：${tag}`);
  try { gitRead('rev-parse', '--verify', '--quiet', `refs/tags/${tag}`); }
  catch { throw new Error(`没有标签 ${tag}；先在 main 上更新 package.json 与 CHANGELOG.md，提交后执行 git tag ${tag}`); }
  const tagged = JSON.parse(gitRead('show', `${tag}:package.json`)).version;
  if ('v' + tagged !== tag) throw new Error(`${tag} 的 package.json 版本是 ${tagged}，与标签不一致`);
  if (!gitRead('show', `${tag}:CHANGELOG.md`).includes(`## ${tag}`)) throw new Error(`${tag} 的 CHANGELOG.md 缺少“## ${tag}”一节`);

  const resolvedDataRoot = dataRoot ?? join(root, ...DATA_PATH_SEGMENTS);
  const runtimeFiles = [];
  if (variant === 'full') {
    const specs = requiredRuntimeSpecs(targetPlatform);
    for (const spec of specs) {
      const prefix = [spec.tool, spec.directory ?? targetPlatform, spec.version].filter(Boolean).join('/');
      const directory = join(resolvedDataRoot, prefix);
      if (!existsSync(directory) || !lstatSync(directory).isDirectory()) {
        if (!spec.required) continue;
        throw new Error(`缺少完整版运行环境目录：${prefix}（查找路径：${directory}）`);
      }
      const { files, symlinks } = collectRuntimeDir(directory);
      // The shared model cache can also hold unrelated models. Ship only the pinned pair.
      const entries = spec.directory === 'models' ? files.filter(f => spec.requiredPaths.includes(f.relPath)) : [...files, ...symlinks];
      const paths = new Set(entries.map(item => item.relPath));
      const missing = spec.requiredPaths.filter(req => !paths.has(req));
      if (missing.length > 0) throw new Error(`完整版运行环境 ${prefix} 缺少必需文件：${missing.join(', ')}`);
      if (spec.tool === 'git') {
        const metadata = JSON.parse(readFileSync(join(directory, 'distribution.json'), 'utf8'));
        if (metadata.digest !== gitReleases[targetPlatform][1]) throw new Error('Git 运行包与目标平台不匹配');
      }
      for (const item of entries) runtimeFiles.push({ ...item, relPath: prefix + '/' + item.relPath });
    }
  }

  const name = variant === 'full'
    ? `AstraLayering-${tag}-full-${targetPlatform}`
    : `AstraLayering-${tag}-portable`;
  const output = join(root, '.release', `${name}.zip`);
  mkdirSync(dirname(output), { recursive: true });

  // Use an isolated temporary GIT_OBJECT_DIRECTORY with the repository's real objects as an alternate,
  // so neither mktree nor bundled runtime blobs ever pollute or bloat .git/objects.
  const realObjects = resolve(root, gitRead('rev-parse', '--git-path', 'objects'));
  const alternateObjects = process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES
    ? `${realObjects}${delimiter}${process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES}`
    : realObjects;
  const tempObjects = mkdtempSync(join(tmpdir(), 'astra-release-objects-'));
  const gitEnv = {
    ...process.env,
    GIT_OBJECT_DIRECTORY: tempObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: alternateObjects,
  };
  const gitExec = (args, options = {}) => execFileSync(gitCommand, args, {
    cwd: root,
    env: gitEnv,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    ...options,
  }).trim();
  const writeTree = entries => gitExec(['mktree', '-z'], { input: entries.join('\0') + '\0' });

  try {
    const example = gitExec(['rev-parse', `${tag}:demos/black-pink-doll`]);
    const runs = writeTree([`040000 tree ${example}\tblack-pink-doll`]);
    // The repository README links to the online gallery and demos, both excluded from the ZIP.
    const guide = gitExec(['rev-parse', `${tag}:showcase/requiem/package-readme.md`]);
    const entries = gitExec(['ls-tree', '-z', tag]).split('\0').filter(Boolean)
      .filter(entry => !['demos', '.run', 'readme.md'].includes(entry.slice(entry.indexOf('\t') + 1)));
    let tree = writeTree([...entries, `100644 blob ${guide}\treadme.md`, `040000 tree ${runs}\t.run`]);

    if (variant === 'full') {
      const fileHashes = hashRegularFiles(gitExec, runtimeFiles.filter(item => item.absPath));
      const dataTree = buildTreeFromRelEntries(writeTree, runtimeFiles.map(item => ({
        relPath: item.relPath,
        mode: item.mode ?? '120000',
        sha: item.absPath ? fileHashes.get(item.absPath) : gitExec(['hash-object', '-w', '--stdin'], { input: item.target }),
      })));
      tree = replaceTreeEntry(gitExec, writeTree, tree, DATA_PATH_SEGMENTS, dataTree);
    }

    gitExec(['-c', 'core.autocrlf=false', 'archive', '--format=zip', `--prefix=${name}/`, '-o', output, tree]);
  } finally {
    rmSync(tempObjects, { recursive: true, force: true });
  }

  // Inspect ZIP central directory without decompressing artwork/binaries or requiring an unzip command.
  const zipEntries = readZipEntries(output);
  const fileNames = new Set(zipEntries.map(entry => entry.name));
  const exampleFiles = ['run.json', 'manifest.json', 'character.kra', 'character.png', 'deformers.json',
    'parameters.json', 'physics.json', 'vtube.json', 'expressions.json', 'motions.json'];
  for (const required of ['readme.md', 'start-workbench.sh', 'web/server.ts', '.agents/skills/live2d-maker/SKILL.md',
    ...exampleFiles.map(file => '.run/black-pink-doll/' + file), 'LICENSE', 'COPYING']) {
    if (!fileNames.has(`${name}/${required}`)) throw new Error(`发布包缺少 ${required}`);
  }
  const stray = zipEntries.find(({ name: file }) =>
    /^[^/]+\/(tutorial|rigging|sam_veirfy|archive|svg-previewer|demos|showcase)\//.test(file)
    || /^[^/]+\/\.run\/(?!black-pink-doll\/)./.test(file));
  if (stray) throw new Error(`发布包含有应排除的文件：${stray.name}`);

  const dataPrefix = `${name}/${DATA_PATH_SEGMENTS.join('/')}/`;
  const dataEntries = zipEntries.filter(entry => entry.name.startsWith(dataPrefix));
  if (variant === 'portable') {
    if (dataEntries.length > 0) {
      throw new Error(`便携版发布包不应包含运行环境文件：${dataEntries[0].name}`);
    }
  } else {
    const expected = new Set(runtimeFiles.map(item => dataPrefix + item.relPath));
    for (const entry of dataEntries) {
      if (entry.name.endsWith('/')) continue;
      if (!expected.delete(entry.name)) throw new Error(`完整版发布包含有意外的运行环境文件：${entry.name}`);
    }
    if (expected.size) throw new Error(`完整版发布包缺少运行环境文件：${expected.values().next().value}`);
  }

  return {
    output,
    variant,
    platform: targetPlatform,
    files: zipEntries.filter(entry => !entry.name.endsWith('/')).length,
    bytes: statSync(output).size,
  };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      variant: { type: 'string', default: 'portable' },
      platform: { type: 'string' },
      'data-root': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log([
      '用法：node scripts/release-pack.mjs [--variant portable|full] [--platform <platform>] [--data-root <dir>] [vX.Y.Z]',
      `支持平台：${SUPPORTED_PLATFORMS.join(', ')}`,
    ].join('\n'));
  } else {
    const result = packRelease({
      tag: positionals[0],
      variant: values.variant,
      platform: values.platform,
      dataRoot: values['data-root'],
    });
    console.log(`${result.output}\n${result.files} 个文件，${(result.bytes / 1048576).toFixed(1)} MB`);
  }
}
