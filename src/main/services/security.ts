import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ipcMain } from 'electron';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import type { MainContext } from '../context';
import { IPC, type OpResult, type SecurityRequest } from '../../shared/ipc-schema';

const execFileAsync = promisify(execFile);

const VAULT_MAGIC = Buffer.from('OMNIVAULT1', 'ascii'); // 9 bytes
const VAULT_FLAG_FILE = 0x01;
const VAULT_FLAG_FOLDER = 0x02;
const VAULT_HEADER_LEN = VAULT_MAGIC.length + 1 + 16 + 12 + 16; // 54 bytes
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KDF_LABEL = 'scrypt (N=16384, r=8, p=1, keylen=32)';

const STEGO_MAGIC = Buffer.from('OMNI', 'ascii'); // 4 bytes

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.avif', '.gif']);
const MEDIA_EXTS = new Set([
  '.mp4',
  '.mkv',
  '.mov',
  '.webm',
  '.avi',
  '.flv',
  '.wmv',
  '.m4v',
  '.mp3',
  '.flac',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
]);

// Curated 256-word clean Diceware-style passphrase list (8 bits per word)
const WORDLIST: readonly string[] = [
  'amber', 'anchor', 'apple', 'arch', 'arrow', 'aspen', 'atlas', 'audio',
  'autumn', 'badge', 'bamboo', 'basin', 'beacon', 'berry', 'birch', 'blade',
  'bloom', 'board', 'border', 'boulder', 'branch', 'breeze', 'bridge', 'bronze',
  'brook', 'canyon', 'canvas', 'carbon', 'castle', 'cedar', 'cellar', 'chalk',
  'cherry', 'cipher', 'circle', 'citadel', 'clover', 'cobalt', 'comet', 'copper',
  'coral', 'corner', 'cosmos', 'cotton', 'crane', 'creek', 'crest', 'crimson',
  'crystal', 'cypress', 'dagger', 'dawn', 'delta', 'desert', 'dial', 'diamond',
  'dolphin', 'drift', 'dune', 'eagle', 'echo', 'ember', 'emerald', 'engine',
  'epoch', 'fable', 'falcon', 'feather', 'ferry', 'field', 'fjord', 'flame',
  'flint', 'flora', 'forest', 'forge', 'fossil', 'fountain', 'frost', 'galaxy',
  'garden', 'garnet', 'geyser', 'glacier', 'globe', 'granite', 'grape', 'gravel',
  'grove', 'harbor', 'harvest', 'haven', 'hazel', 'hearth', 'helix', 'hollow',
  'horizon', 'hunter', 'icicle', 'indigo', 'inlet', 'iron', 'island', 'ivory',
  'jacket', 'jasper', 'jigsaw', 'journey', 'juniper', 'kelp', 'kernel', 'kettle',
  'kestrel', 'kindle', 'kitten', 'knight', 'lagoon', 'lantern', 'larch', 'lariat',
  'laurel', 'ledger', 'lemon', 'lichen', 'linden', 'linen', 'lotus', 'lumber',
  'lunar', 'magnet', 'mango', 'mantle', 'maple', 'marble', 'margin', 'meadow',
  'melody', 'mercury', 'mesa', 'meteor', 'mirror', 'mist', 'monarch', 'moss',
  'moth', 'nebula', 'nectar', 'needle', 'nickel', 'nimbus', 'north', 'nutmeg',
  'oasis', 'ocean', 'ochre', 'olive', 'omega', 'onyx', 'opal', 'orbit',
  'orchid', 'osprey', 'otter', 'oxbow', 'paddle', 'palace', 'panther', 'paper',
  'parcel', 'parlor', 'pebble', 'pencil', 'pepper', 'petal', 'pewter', 'photon',
  'pigeon', 'pillar', 'pine', 'planet', 'plaza', 'plum', 'pocket', 'poplar',
  'portal', 'prism', 'pulse', 'quartz', 'quiver', 'radar', 'radish', 'raven',
  'reef', 'relic', 'ridge', 'ripple', 'river', 'robin', 'rocket', 'roost',
  'saffron', 'sailor', 'salmon', 'sample', 'satchel', 'scarlet', 'sconce', 'scroll',
  'sector', 'shadow', 'shell', 'shield', 'signal', 'silver', 'slate', 'solstice',
  'sonar', 'spark', 'sparrow', 'sphere', 'spruce', 'stable', 'stellar', 'stone',
  'stream', 'summit', 'sunset', 'swift', 'symbol', 'tablet', 'talon', 'tanger',
  'tassel', 'temple', 'thimble', 'thistle', 'thunder', 'ticket', 'timber', 'topaz',
  'tower', 'trail', 'treble', 'tundra', 'tunnel', 'turbine', 'turtle', 'umber',
  'valley', 'vector', 'velvet', 'vessel', 'violet', 'voyage', 'walnut', 'willow',
];

type ExtendedOperation =
  | SecurityRequest['operation']
  | 'encrypt-folder'
  | 'decrypt-folder'
  | 'generate-keypair'
  | 'sign-file'
  | 'verify-signature'
  | 'stego-hide'
  | 'stego-extract';

interface ExtendedSecurityRequest extends Omit<SecurityRequest, 'operation'> {
  operation: ExtendedOperation;
  outputDir?: string;
  shredOriginal?: boolean;
  backupOriginal?: boolean;
  keyType?: 'ed25519' | 'rsa';
  rsaBits?: 2048 | 4096;
  privateKeyPem?: string;
  publicKeyPem?: string;
  signatureBase64?: string;
  separator?: string;
  capitalize?: boolean;
}

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      passphrase,
      salt,
      32,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 },
      (err, derived) => {
        if (err) reject(err);
        else resolve(derived);
      },
    );
  });
}

function hashFileStream(filePath: string, algorithm: 'md5' | 'sha1' | 'sha256' | 'sha512'): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function safeEqualHex(a: string, b: string): boolean {
  const cleanA = a.trim().toLowerCase().replace(/\s+/g, '');
  const cleanB = b.trim().toLowerCase().replace(/\s+/g, '');
  if (!cleanA || cleanA.length !== cleanB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(cleanA, 'utf8'), Buffer.from(cleanB, 'utf8'));
  } catch {
    return false;
  }
}

async function shredFileOnDisk(filePath: string, passes: number): Promise<{ passes: number; bytesWiped: number }> {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error('Only regular files can be shredded.');
  }
  const safePasses = Math.max(1, Math.min(7, Math.floor(passes || 3)));
  const fileSize = stat.size;
  const chunkSize = 1024 * 1024;
  const fd = fs.openSync(filePath, 'r+');

  try {
    for (let pass = 0; pass < safePasses; pass++) {
      const isFinalZero = pass === safePasses - 1;
      let offset = 0;
      while (offset < fileSize) {
        const len = Math.min(chunkSize, fileSize - offset);
        const buf = isFinalZero ? Buffer.alloc(len, 0) : crypto.randomBytes(len);
        fs.writeSync(fd, buf, 0, len, offset);
        offset += len;
      }
      fs.fsyncSync(fd);
    }
  } finally {
    fs.closeSync(fd);
  }

  // Rename to random hex name before unlink to obscure directory entry metadata
  const randomName = `.${crypto.randomBytes(12).toString('hex')}.tmp`;
  const tempPath = path.join(path.dirname(filePath), randomName);
  try {
    fs.renameSync(filePath, tempPath);
    fs.unlinkSync(tempPath);
  } catch {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }

  return { passes: safePasses, bytesWiped: fileSize };
}

/**
 * Iterative, junction-safe folder walk for vault encryption.
 * Uses `lstat(..., { bigint: true })` (flags NTFS junctions as symlinks on
 * Windows, unlike `Dirent.isSymbolicLink()`), a visited (dev, ino) set to
 * make cycles impossible, a depth cap, bounded concurrency, and fully
 * async IO so encrypting a large tree never blocks Electron's main thread
 * or overflows the call stack.
 */
async function collectFolderFiles(
  rootDir: string,
): Promise<Array<{ absPath: string; relPath: string; size: number }>> {
  const MAX_DEPTH = 32;
  const CONCURRENCY = 28;
  const results: Array<{ absPath: string; relPath: string; size: number }> = [];
  const visited = new Set<string>();

  let rootStat: Awaited<ReturnType<typeof fs.promises.lstat>>;
  try {
    rootStat = await fs.promises.lstat(rootDir, { bigint: true });
  } catch {
    return results;
  }
  if (rootStat.ino !== 0n) visited.add(`${rootStat.dev.toString()}:${rootStat.ino.toString()}`);

  interface DirTask { dir: string; depth: number }
  const queue: DirTask[] = [{ dir: rootDir, depth: 0 }];
  let cursor = 0;

  while (cursor < queue.length) {
    const batch = queue.slice(cursor, cursor + CONCURRENCY);
    cursor += batch.length;
    await Promise.all(
      batch.map(async ({ dir, depth }) => {
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          return; // unreadable/locked dir: skip silently
        }
        // Bounded-parallel lstat in chunks of the concurrency limit.
        for (let i = 0; i < entries.length; i += CONCURRENCY) {
          const chunk = entries.slice(i, i + CONCURRENCY);
          const stats = await Promise.all(
            chunk.map(async (entry) => {
              const abs = path.join(dir, entry.name);
              try {
                const st = await fs.promises.lstat(abs, { bigint: true });
                return st.isSymbolicLink() ? null : { abs, st };
              } catch {
                return null;
              }
            }),
          );
          for (const item of stats) {
            if (!item) continue;
            if (item.st.isDirectory()) {
              if (depth >= MAX_DEPTH) continue;
              const key =
                item.st.ino !== 0n ? `${item.st.dev.toString()}:${item.st.ino.toString()}` : null;
              if (key) {
                if (visited.has(key)) continue;
                visited.add(key);
              }
              queue.push({ dir: item.abs, depth: depth + 1 });
            } else if (item.st.isFile()) {
              results.push({
                absPath: item.abs,
                relPath: path.relative(rootDir, item.abs).split(path.sep).join('/'),
                size: Number(item.st.size),
              });
            }
          }
        }
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return results;
}

async function encryptSingleFile(
  inputPath: string,
  passphrase: string,
  outputPath: string,
  shredOriginal: boolean,
): Promise<{ outputPath: string; sizeBytes: number }> {
  const stat = fs.statSync(inputPath);
  if (!stat.isFile()) throw new Error('Input path is not a file.');

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const outFd = fs.openSync(outputPath, 'w');
  try {
    // Write placeholder header
    fs.writeSync(outFd, Buffer.alloc(VAULT_HEADER_LEN, 0), 0, VAULT_HEADER_LEN, 0);

    let writePos = VAULT_HEADER_LEN;
    const writeChunk = (chunk: Buffer) => {
      if (chunk.length === 0) return;
      fs.writeSync(outFd, chunk, 0, chunk.length, writePos);
      writePos += chunk.length;
    };

    const metaBuf = Buffer.from(
      JSON.stringify({ name: path.basename(inputPath), size: stat.size }),
      'utf8',
    );
    const metaLenBuf = Buffer.alloc(4);
    metaLenBuf.writeUInt32BE(metaBuf.length, 0);
    writeChunk(cipher.update(metaLenBuf));
    writeChunk(cipher.update(metaBuf));

    const inFd = fs.openSync(inputPath, 'r');
    try {
      const readBuf = Buffer.alloc(1024 * 1024);
      let readPos = 0;
      while (readPos < stat.size) {
        const bytesRead = fs.readSync(inFd, readBuf, 0, readBuf.length, readPos);
        if (bytesRead === 0) break;
        readPos += bytesRead;
        writeChunk(cipher.update(readBuf.subarray(0, bytesRead)));
      }
    } finally {
      fs.closeSync(inFd);
    }

    writeChunk(cipher.final());
    const authTag = cipher.getAuthTag();

    const header = Buffer.concat([
      VAULT_MAGIC,
      Buffer.from([VAULT_FLAG_FILE]),
      salt,
      iv,
      authTag,
    ]);
    fs.writeSync(outFd, header, 0, header.length, 0);
  } catch (err) {
    fs.closeSync(outFd);
    try {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    } catch {
      // ignore
    }
    throw err;
  }
  fs.closeSync(outFd);

  if (shredOriginal) {
    await shredFileOnDisk(inputPath, 3);
  }

  return { outputPath, sizeBytes: fs.statSync(outputPath).size };
}

async function encryptFolder(
  folderPath: string,
  passphrase: string,
  outputPath: string,
): Promise<{ outputPath: string; sizeBytes: number; fileCount: number }> {
  const stat = fs.statSync(folderPath);
  if (!stat.isDirectory()) throw new Error('Input path is not a folder.');

  const files = await collectFolderFiles(folderPath);
  const manifest = {
    rootName: path.basename(folderPath),
    files: files.map((f) => ({ relPath: f.relPath, size: f.size })),
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
  const manifestLenBuf = Buffer.alloc(4);
  manifestLenBuf.writeUInt32BE(manifestBuf.length, 0);

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const outFd = fs.openSync(outputPath, 'w');
  try {
    fs.writeSync(outFd, Buffer.alloc(VAULT_HEADER_LEN, 0), 0, VAULT_HEADER_LEN, 0);
    let writePos = VAULT_HEADER_LEN;
    const writeChunk = (chunk: Buffer) => {
      if (chunk.length === 0) return;
      fs.writeSync(outFd, chunk, 0, chunk.length, writePos);
      writePos += chunk.length;
    };

    writeChunk(cipher.update(manifestLenBuf));
    writeChunk(cipher.update(manifestBuf));

    const readBuf = Buffer.alloc(1024 * 1024);
    for (const file of files) {
      const fd = fs.openSync(file.absPath, 'r');
      try {
        let pos = 0;
        while (pos < file.size) {
          const n = fs.readSync(fd, readBuf, 0, readBuf.length, pos);
          if (n === 0) break;
          pos += n;
          writeChunk(cipher.update(readBuf.subarray(0, n)));
        }
      } finally {
        fs.closeSync(fd);
      }
    }

    writeChunk(cipher.final());
    const authTag = cipher.getAuthTag();
    const header = Buffer.concat([
      VAULT_MAGIC,
      Buffer.from([VAULT_FLAG_FOLDER]),
      salt,
      iv,
      authTag,
    ]);
    fs.writeSync(outFd, header, 0, header.length, 0);
  } catch (err) {
    fs.closeSync(outFd);
    try {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    } catch {
      // ignore
    }
    throw err;
  }
  fs.closeSync(outFd);

  return { outputPath, sizeBytes: fs.statSync(outputPath).size, fileCount: files.length };
}

async function decryptVault(
  inputPath: string,
  passphrase: string,
  outputDirOverride?: string,
  explicitOutputPath?: string,
): Promise<{ outputPath: string; outputPaths: string[]; isFolder: boolean; sizeBytes: number }> {
  const stat = fs.statSync(inputPath);
  if (stat.size < VAULT_HEADER_LEN + 4) {
    throw new Error('File is too small to be a valid .omnivault archive.');
  }

  const inFd = fs.openSync(inputPath, 'r');
  let flag: number;
  let salt: Buffer;
  let iv: Buffer;
  let authTag: Buffer;

  try {
    const header = Buffer.alloc(VAULT_HEADER_LEN);
    fs.readSync(inFd, header, 0, VAULT_HEADER_LEN, 0);
    const magic = header.subarray(0, VAULT_MAGIC.length);
    if (!magic.equals(VAULT_MAGIC)) {
      throw new Error('Invalid vault header. Not an OmniBox .omnivault file.');
    }
    flag = header[VAULT_MAGIC.length];
    const saltStart = VAULT_MAGIC.length + 1;
    salt = header.subarray(saltStart, saltStart + 16);
    iv = header.subarray(saltStart + 16, saltStart + 28);
    authTag = header.subarray(saltStart + 28, saltStart + 44);
  } finally {
    fs.closeSync(inFd);
  }

  const key = await deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  // First decrypt into a temporary file so auth-tag failure never writes corrupted files to destination
  const tempDecrypted = path.join(
    os.tmpdir(),
    `omnibox-dec-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.bin`,
  );

  try {
    const rFd = fs.openSync(inputPath, 'r');
    const wFd = fs.openSync(tempDecrypted, 'w');
    try {
      const readBuf = Buffer.alloc(1024 * 1024);
      let readPos = VAULT_HEADER_LEN;
      let writePos = 0;
      while (readPos < stat.size) {
        const n = fs.readSync(rFd, readBuf, 0, readBuf.length, readPos);
        if (n === 0) break;
        readPos += n;
        const dec = decipher.update(readBuf.subarray(0, n));
        if (dec.length > 0) {
          fs.writeSync(wFd, dec, 0, dec.length, writePos);
          writePos += dec.length;
        }
      }
      const fin = decipher.final();
      if (fin.length > 0) {
        fs.writeSync(wFd, fin, 0, fin.length, writePos);
      }
    } finally {
      fs.closeSync(rFd);
      fs.closeSync(wFd);
    }

    const baseDir = outputDirOverride || path.dirname(inputPath);
    fs.mkdirSync(baseDir, { recursive: true });

    const dFd = fs.openSync(tempDecrypted, 'r');
    try {
      const lenBuf = Buffer.alloc(4);
      fs.readSync(dFd, lenBuf, 0, 4, 0);
      const metaLen = lenBuf.readUInt32BE(0);
      const decSize = fs.fstatSync(dFd).size;
      // Bound the manifest allocation to the actual temp-file size (crafted
      // vaults must not force a multi-GB allocation before validation).
      if (!Number.isFinite(metaLen) || metaLen < 0 || metaLen > decSize || metaLen > 16 * 1024 * 1024) {
        throw new Error('Corrupt vault: invalid metadata length');
      }
      const metaBuf = Buffer.alloc(metaLen);
      fs.readSync(dFd, metaBuf, 0, metaLen, 4);
      let dataOffset = 4 + metaLen;

      if (flag === VAULT_FLAG_FILE) {
        const meta = JSON.parse(metaBuf.toString('utf8')) as { name: string; size: number };
        const safeName = path.basename(meta.name || 'decrypted.bin');
        let target = explicitOutputPath || path.join(baseDir, safeName);
        if (!explicitOutputPath && fs.existsSync(target)) {
          const ext = path.extname(safeName);
          const stem = path.basename(safeName, ext);
          target = path.join(baseDir, `${stem}.decrypted${ext}`);
        }
        const outFd = fs.openSync(target, 'w');
        try {
          const buf = Buffer.alloc(1024 * 1024);
          let remaining = meta.size;
          let outPos = 0;
          while (remaining > 0) {
            const n = fs.readSync(dFd, buf, 0, Math.min(buf.length, remaining), dataOffset);
            if (n === 0) break;
            fs.writeSync(outFd, buf, 0, n, outPos);
            dataOffset += n;
            outPos += n;
            remaining -= n;
          }
        } finally {
          fs.closeSync(outFd);
        }
        return {
          outputPath: target,
          outputPaths: [target],
          isFolder: false,
          sizeBytes: fs.statSync(target).size,
        };
      }

      if (flag === VAULT_FLAG_FOLDER) {
        const manifest = JSON.parse(metaBuf.toString('utf8')) as {
          rootName: string;
          files: Array<{ relPath: string; size: number }>;
        };
        const safeRoot = path.basename(manifest.rootName || 'decrypted-folder');
        let destRoot = path.join(baseDir, safeRoot);
        if (fs.existsSync(destRoot)) {
          destRoot = path.join(baseDir, `${safeRoot}_decrypted_${Date.now()}`);
        }
        fs.mkdirSync(destRoot, { recursive: true });
        const resolvedRoot = path.resolve(destRoot);
        const extracted: string[] = [];
        let totalSize = 0;
        const buf = Buffer.alloc(1024 * 1024);

        for (const f of manifest.files) {
          const target = path.resolve(destRoot, f.relPath);
          if (!target.startsWith(resolvedRoot + path.sep) && target !== resolvedRoot) {
            throw new Error(`Unsafe path detected inside vault archive: ${f.relPath}`);
          }
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const outFd = fs.openSync(target, 'w');
          try {
            let remaining = f.size;
            let outPos = 0;
            while (remaining > 0) {
              const n = fs.readSync(dFd, buf, 0, Math.min(buf.length, remaining), dataOffset);
              if (n === 0) break;
              fs.writeSync(outFd, buf, 0, n, outPos);
              dataOffset += n;
              outPos += n;
              remaining -= n;
            }
          } finally {
            fs.closeSync(outFd);
          }
          extracted.push(target);
          totalSize += f.size;
        }
        return { outputPath: destRoot, outputPaths: extracted, isFolder: true, sizeBytes: totalSize };
      }

      throw new Error(`Unknown vault archive type flag: ${flag}`);
    } finally {
      fs.closeSync(dFd);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('Unsupported state or unable to authenticate data')) {
      throw new Error('Decryption failed: wrong passphrase or file has been tampered with.');
    }
    throw err;
  } finally {
    try {
      if (fs.existsSync(tempDecrypted)) fs.unlinkSync(tempDecrypted);
    } catch {
      // ignore
    }
  }
}

async function encryptTextValue(text: string, passphrase: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `OMNI1:${salt.toString('base64')}:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

async function decryptTextValue(payload: string, passphrase: string): Promise<string> {
  const parts = payload.trim().split(':');
  if (parts.length !== 5 || parts[0] !== 'OMNI1') {
    throw new Error('Invalid encrypted text format (expected OMNI1:salt:iv:tag:data).');
  }
  const salt = Buffer.from(parts[1], 'base64');
  const iv = Buffer.from(parts[2], 'base64');
  const tag = Buffer.from(parts[3], 'base64');
  const data = Buffer.from(parts[4], 'base64');
  const key = await deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    const dec = Buffer.concat([decipher.update(data), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    throw new Error('Decryption failed: incorrect passphrase or corrupted ciphertext.');
  }
}

interface MetadataSummary {
  path: string;
  name: string;
  ext: string;
  sizeBytes: number;
  tagCount: number;
  supported: boolean;
  engine: string;
  tags: Record<string, string>;
  note?: string;
}

async function inspectFileMetadata(ctx: MainContext, filePath: string): Promise<MetadataSummary> {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const base: MetadataSummary = {
    path: filePath,
    name: path.basename(filePath),
    ext,
    sizeBytes: stat.size,
    tagCount: 0,
    supported: false,
    engine: 'none',
    tags: {},
  };

  if (IMAGE_EXTS.has(ext)) {
    base.supported = true;
    base.engine = 'sharp';
    const meta = await sharp(filePath).metadata();
    const tags: Record<string, string> = {};
    if (meta.format) tags['Format'] = String(meta.format).toUpperCase();
    if (meta.width && meta.height) tags['Dimensions'] = `${meta.width} × ${meta.height}`;
    if (meta.space) tags['Color Space'] = meta.space;
    if (meta.density) tags['Density (DPI)'] = String(meta.density);
    if (meta.orientation) tags['EXIF Orientation'] = String(meta.orientation);
    if (meta.exif) tags['EXIF Block'] = `${meta.exif.length} bytes`;
    if (meta.icc) tags['ICC Profile'] = `${meta.icc.length} bytes`;
    if (meta.xmp) tags['XMP Packet'] = `${meta.xmp.length} bytes`;
    if (meta.iptc) tags['IPTC Block'] = `${meta.iptc.length} bytes`;

    const exiftoolPath = await ctx.engines.resolvePath('exiftool');
    if (exiftoolPath) {
      try {
        const { stdout } = await execFileAsync(exiftoolPath, ['-j', '-n', filePath], {
          timeout: 8000,
          windowsHide: true,
        });
        const arr = JSON.parse(stdout) as Array<Record<string, unknown>>;
        if (arr[0]) {
          base.engine = 'exiftool + sharp';
          for (const [k, v] of Object.entries(arr[0])) {
            if (k === 'SourceFile' || k === 'Directory') continue;
            if (v !== undefined && v !== null && String(v).length < 180) {
              tags[k] = String(v);
            }
          }
        }
      } catch {
        // Fallback to sharp-only summary
      }
    }

    const privacyKeys = ['EXIF Block', 'XMP Packet', 'IPTC Block', 'ICC Profile', 'EXIF Orientation'];
    const detectedCount =
      base.engine.startsWith('exiftool')
        ? Object.keys(tags).length
        : privacyKeys.filter((k) => k in tags).length;
    base.tags = tags;
    base.tagCount = detectedCount;
    return base;
  }

  if (ext === '.pdf') {
    base.supported = true;
    base.engine = 'pdf-lib';
    const bytes = fs.readFileSync(filePath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const tags: Record<string, string> = {};
    const title = pdf.getTitle();
    const author = pdf.getAuthor();
    const subject = pdf.getSubject();
    const keywords = pdf.getKeywords();
    const creator = pdf.getCreator();
    const producer = pdf.getProducer();
    const cDate = pdf.getCreationDate();
    const mDate = pdf.getModificationDate();
    if (title) tags['Title'] = title;
    if (author) tags['Author'] = author;
    if (subject) tags['Subject'] = subject;
    if (keywords) tags['Keywords'] = keywords;
    if (creator) tags['Creator'] = creator;
    if (producer) tags['Producer'] = producer;
    if (cDate) tags['CreationDate'] = cDate.toISOString();
    if (mDate) tags['ModificationDate'] = mDate.toISOString();
    tags['Pages'] = String(pdf.getPageCount());
    base.tags = tags;
    base.tagCount = Object.keys(tags).filter((k) => k !== 'Pages').length;
    return base;
  }

  if (MEDIA_EXTS.has(ext)) {
    const ffprobe = await ctx.engines.resolvePath('ffprobe');
    if (!ffprobe) {
      base.note = 'FFprobe not detected. Install FFmpeg to inspect and strip audio/video metadata.';
      return base;
    }
    base.supported = true;
    base.engine = 'ffprobe/ffmpeg';
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', filePath],
      { timeout: 10000, windowsHide: true },
    );
    const parsed = JSON.parse(stdout) as { format?: { tags?: Record<string, string>; format_name?: string } };
    const tags: Record<string, string> = {};
    if (parsed.format?.tags) {
      for (const [k, v] of Object.entries(parsed.format.tags)) {
        tags[k] = String(v);
      }
    }
    base.tags = tags;
    base.tagCount = Object.keys(tags).length;
    return base;
  }

  base.note = `Unsupported format (${ext || 'unknown'}). Supported: JPG, PNG, WebP, TIFF, AVIF, GIF, PDF, MP4, MKV, MOV, WebM, AVI, MP3, FLAC, WAV, M4A, OGG.`;
  return base;
}

async function stripFileMetadata(
  ctx: MainContext,
  filePath: string,
  backupOriginal: boolean,
): Promise<{ outputPath: string; engine: string }> {
  const ext = path.extname(filePath).toLowerCase();
  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, ext);
  const tempPath = path.join(dir, `.${stem}.clean.${crypto.randomBytes(4).toString('hex')}${ext}`);

  const finalize = () => {
    if (backupOriginal) {
      const backupPath = path.join(dir, `${stem}.backup${ext}`);
      if (!fs.existsSync(backupPath)) {
        fs.copyFileSync(filePath, backupPath);
      }
    }
    fs.renameSync(tempPath, filePath);
  };

  if (IMAGE_EXTS.has(ext)) {
    // Sharp strips EXIF, XMP, IPTC, and ICC by default unless .withMetadata() is called
    const pipeline = sharp(filePath).rotate();
    if (ext === '.jpg' || ext === '.jpeg') {
      await pipeline.jpeg({ quality: 92, mozjpeg: true }).toFile(tempPath);
    } else if (ext === '.png') {
      await pipeline.png().toFile(tempPath);
    } else if (ext === '.webp') {
      await pipeline.webp({ quality: 92 }).toFile(tempPath);
    } else if (ext === '.avif') {
      await pipeline.avif({ quality: 80 }).toFile(tempPath);
    } else if (ext === '.tif' || ext === '.tiff') {
      await pipeline.tiff().toFile(tempPath);
    } else {
      await pipeline.toFile(tempPath);
    }
    finalize();
    return { outputPath: filePath, engine: 'sharp' };
  }

  if (ext === '.pdf') {
    const bytes = fs.readFileSync(filePath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    pdf.setTitle('');
    pdf.setAuthor('');
    pdf.setSubject('');
    pdf.setKeywords([]);
    pdf.setCreator('');
    pdf.setProducer('');
    const epoch = new Date(0);
    pdf.setCreationDate(epoch);
    pdf.setModificationDate(epoch);
    const saved = await pdf.save({ useObjectStreams: true });
    fs.writeFileSync(tempPath, saved);
    finalize();
    return { outputPath: filePath, engine: 'pdf-lib' };
  }

  if (MEDIA_EXTS.has(ext)) {
    const ffmpeg = await ctx.engines.resolvePath('ffmpeg');
    if (!ffmpeg) {
      throw new Error('FFmpeg is required to strip metadata from audio/video files.');
    }
    await execFileAsync(
      ffmpeg,
      ['-y', '-i', filePath, '-map_metadata', '-1', '-c', 'copy', tempPath],
      { timeout: 60000, windowsHide: true },
    );
    finalize();
    return { outputPath: filePath, engine: 'ffmpeg' };
  }

  throw new Error(`Unsupported file type for metadata scrubbing: ${ext || 'unknown'}`);
}

async function stegoHideMessage(
  inputPath: string,
  message: string,
  outputPath: string,
): Promise<{ outputPath: string; bitsUsed: number; capacityBits: number }> {
  const payloadBuf = Buffer.from(message, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payloadBuf.length, 0);
  const packet = Buffer.concat([STEGO_MAGIC, lenBuf, payloadBuf]);
  const totalBits = packet.length * 8;

  const { data, info } = await sharp(inputPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const capacityBits = info.width * info.height * 3; // R, G, B channels (alpha untouched)
  if (totalBits > capacityBits) {
    throw new Error(
      `Message is too large for this image. Needs ${totalBits} bits (${packet.length} bytes), image capacity is ${capacityBits} bits (${Math.floor(capacityBits / 8)} bytes).`,
    );
  }

  const outData = Buffer.from(data);
  let bitIdx = 0;
  for (let i = 0; i < outData.length && bitIdx < totalBits; i++) {
    if (i % 4 === 3) continue; // skip alpha channel
    const byteIndex = Math.floor(bitIdx / 8);
    const bitOffset = 7 - (bitIdx % 8);
    const bit = (packet[byteIndex] >> bitOffset) & 1;
    outData[i] = (outData[i] & 0xfe) | bit;
    bitIdx++;
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await sharp(outData, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toFile(outputPath);

  return { outputPath, bitsUsed: totalBits, capacityBits };
}

async function stegoExtractMessage(inputPath: string): Promise<{ message: string; bytesLength: number }> {
  const { data, info } = await sharp(inputPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const totalRgbSlots = info.width * info.height * 3;
  if (totalRgbSlots < 64) {
    throw new Error('Image is too small to contain a hidden message.');
  }

  const readByteAt = (byteIdx: number): number => {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      const bitPos = byteIdx * 8 + b;
      const pixelIndex = Math.floor(bitPos / 3);
      const ch = bitPos % 3;
      const dataIndex = pixelIndex * 4 + ch;
      val = (val << 1) | (data[dataIndex] & 1);
    }
    return val;
  };

  const magic = Buffer.alloc(4);
  for (let i = 0; i < 4; i++) magic[i] = readByteAt(i);
  if (!magic.equals(STEGO_MAGIC)) {
    throw new Error('No OmniBox LSB message header found in this image.');
  }

  const lenBuf = Buffer.alloc(4);
  for (let i = 0; i < 4; i++) lenBuf[i] = readByteAt(4 + i);
  const payloadLen = lenBuf.readUInt32BE(0);
  const maxBytes = Math.floor(totalRgbSlots / 8) - 8;
  if (payloadLen > maxBytes || payloadLen > 10 * 1024 * 1024) {
    throw new Error('Corrupted or invalid hidden message length header.');
  }

  const payload = Buffer.alloc(payloadLen);
  for (let i = 0; i < payloadLen; i++) {
    payload[i] = readByteAt(8 + i);
  }

  return { message: payload.toString('utf8'), bytesLength: payloadLen };
}

function generatePasswordOrPassphrase(req: ExtendedSecurityRequest): {
  value: string;
  entropyBits: number;
  poolSize: number;
  mode: 'password' | 'passphrase';
} {
  if (req.passphraseWords && req.passphraseWords > 0) {
    const count = Math.max(3, Math.min(12, Math.floor(req.passphraseWords)));
    const sep = req.separator ?? '-';
    const words: string[] = [];
    for (let i = 0; i < count; i++) {
      let w = WORDLIST[crypto.randomInt(0, WORDLIST.length)];
      if (req.capitalize) w = w.charAt(0).toUpperCase() + w.slice(1);
      words.push(w);
    }
    const entropyBits = Math.round(count * Math.log2(WORDLIST.length) * 10) / 10;
    return { value: words.join(sep), entropyBits, poolSize: WORDLIST.length, mode: 'passphrase' };
  }

  const length = Math.max(6, Math.min(128, Math.floor(req.passwordLength ?? 20)));
  let upper = req.includeUpper !== false ? 'ABCDEFGHJKLMNPQRSTUVWXYZ' : '';
  let lower = req.includeLower !== false ? 'abcdefghijkmnopqrstuvwxyz' : '';
  let nums = req.includeNumbers !== false ? '23456789' : '';
  const syms = req.includeSymbols !== false ? '!@#$%^&*()-_=+[]{};:,.?/' : '';

  if (!req.excludeAmbiguous) {
    if (req.includeUpper !== false) upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (req.includeLower !== false) lower = 'abcdefghijklmnopqrstuvwxyz';
    if (req.includeNumbers !== false) nums = '0123456789';
  }

  const pool = `${upper}${lower}${nums}${syms}` || 'abcdefghijklmnopqrstuvwxyz';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += pool[crypto.randomInt(0, pool.length)];
  }
  const entropyBits = Math.round(length * Math.log2(pool.length) * 10) / 10;
  return { value: result, entropyBits, poolSize: pool.length, mode: 'password' };
}

export function registerSecurityHandlers(ctx: MainContext): void {
  ipcMain.handle(IPC.SECURITY_OP, async (_event, rawReq: ExtendedSecurityRequest): Promise<OpResult> => {
    try {
      const req = rawReq;
      const algo = req.algorithm ?? 'sha256';

      switch (req.operation) {
        case 'hash-text': {
          const text = req.text ?? '';
          const hash = crypto.createHash(algo).update(text, 'utf8').digest('hex');
          return {
            ok: true,
            message: hash,
            meta: {
              algorithm: algo,
              hash,
              all: {
                md5: crypto.createHash('md5').update(text, 'utf8').digest('hex'),
                sha1: crypto.createHash('sha1').update(text, 'utf8').digest('hex'),
                sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
                sha512: crypto.createHash('sha512').update(text, 'utf8').digest('hex'),
              },
            },
          };
        }

        case 'hash-file': {
          const filePath = req.inputPaths?.[0];
          if (!filePath || !fs.existsSync(filePath)) {
            return { ok: false, error: 'Please select a valid local file.' };
          }
          const stat = fs.statSync(filePath);
          const hash = await hashFileStream(filePath, algo);
          return {
            ok: true,
            message: hash,
            sizeBytes: stat.size,
            meta: {
              algorithm: algo,
              hash,
              fileName: path.basename(filePath),
              sizeBytes: stat.size,
            },
          };
        }

        case 'verify-checksum': {
          const filePath = req.inputPaths?.[0];
          const expected = (req.expectedHash ?? '').trim();
          if (!filePath || !fs.existsSync(filePath)) {
            return { ok: false, error: 'Please select a valid local file.' };
          }
          if (!expected) {
            return { ok: false, error: 'Provide a reference checksum to compare against.' };
          }
          const computed = await hashFileStream(filePath, algo);
          const match = safeEqualHex(computed, expected);
          return {
            ok: true,
            message: match ? 'Checksum matches reference hash.' : 'Checksum mismatch!',
            meta: { algorithm: algo, computed, expected, match },
          };
        }

        case 'hmac': {
          const secret = req.secret ?? '';
          if (!secret) return { ok: false, error: 'HMAC secret key is required.' };
          const hmacAlgo = algo === 'md5' ? 'sha256' : algo;
          const filePath = req.inputPaths?.[0];
          let signature = '';
          if (filePath && fs.existsSync(filePath)) {
            const h = crypto.createHmac(hmacAlgo, secret);
            await new Promise<void>((resolve, reject) => {
              const s = fs.createReadStream(filePath);
              s.on('data', (c) => h.update(c));
              s.on('end', () => resolve());
              s.on('error', reject);
            });
            signature = h.digest('hex');
          } else {
            signature = crypto.createHmac(hmacAlgo, secret).update(req.text ?? '', 'utf8').digest('hex');
          }
          return { ok: true, message: signature, meta: { algorithm: hmacAlgo, signature } };
        }

        case 'password-gen': {
          const generated = generatePasswordOrPassphrase(req);
          return { ok: true, message: generated.value, meta: generated };
        }

        case 'encrypt-text': {
          if (!req.secret) return { ok: false, error: 'Passphrase is required.' };
          const ciphertext = await encryptTextValue(req.text ?? '', req.secret);
          return { ok: true, message: ciphertext, meta: { ciphertext, kdf: KDF_LABEL, cipher: 'AES-256-GCM' } };
        }

        case 'decrypt-text': {
          if (!req.secret) return { ok: false, error: 'Passphrase is required.' };
          const plaintext = await decryptTextValue(req.text ?? '', req.secret);
          return { ok: true, message: plaintext, meta: { plaintext } };
        }

        case 'encrypt-file': {
          const paths = req.inputPaths ?? [];
          const secret = req.secret ?? '';
          if (paths.length === 0) return { ok: false, error: 'Select at least one file to encrypt.' };
          if (!secret) return { ok: false, error: 'Enter a master passphrase.' };

          const outputs: string[] = [];
          let totalBytes = 0;
          for (const inputPath of paths) {
            if (!fs.existsSync(inputPath)) continue;
            const st = fs.statSync(inputPath);
            if (st.isDirectory()) {
              const out =
                req.outputPath && paths.length === 1
                  ? req.outputPath
                  : path.join(req.outputDir || path.dirname(inputPath), `${path.basename(inputPath)}.omnivault`);
              const res = await encryptFolder(inputPath, secret, out);
              outputs.push(res.outputPath);
              totalBytes += res.sizeBytes;
            } else {
              const out =
                req.outputPath && paths.length === 1
                  ? req.outputPath
                  : path.join(req.outputDir || path.dirname(inputPath), `${path.basename(inputPath)}.omnivault`);
              const res = await encryptSingleFile(inputPath, secret, out, Boolean(req.shredOriginal));
              outputs.push(res.outputPath);
              totalBytes += res.sizeBytes;
            }
          }
          ctx.store.addHistory({
            kind: 'security',
            title: `Encrypted ${outputs.length} item${outputs.length === 1 ? '' : 's'} (AES-256-GCM)`,
            outputPath: outputs[0],
            status: 'completed',
            sizeBytes: totalBytes,
          });
          return {
            ok: true,
            outputPath: outputs[0],
            outputPaths: outputs,
            sizeBytes: totalBytes,
            message: `Encrypted ${outputs.length} item${outputs.length === 1 ? '' : 's'} with AES-256-GCM + ${KDF_LABEL}.`,
            meta: { kdf: KDF_LABEL, cipher: 'AES-256-GCM', shredded: Boolean(req.shredOriginal) },
          };
        }

        case 'encrypt-folder': {
          const folderPath = req.inputPaths?.[0];
          if (!folderPath || !fs.existsSync(folderPath)) return { ok: false, error: 'Select a valid folder.' };
          if (!req.secret) return { ok: false, error: 'Enter a master passphrase.' };
          const out =
            req.outputPath ||
            path.join(req.outputDir || path.dirname(folderPath), `${path.basename(folderPath)}.omnivault`);
          const res = await encryptFolder(folderPath, req.secret, out);
          ctx.store.addHistory({
            kind: 'security',
            title: `Encrypted folder (${res.fileCount} files)`,
            outputPath: res.outputPath,
            status: 'completed',
            sizeBytes: res.sizeBytes,
          });
          return {
            ok: true,
            outputPath: res.outputPath,
            sizeBytes: res.sizeBytes,
            message: `Encrypted folder (${res.fileCount} files) into ${path.basename(res.outputPath)}.`,
            meta: { kdf: KDF_LABEL, fileCount: res.fileCount },
          };
        }

        case 'decrypt-file':
        case 'decrypt-folder': {
          const paths = req.inputPaths ?? [];
          const secret = req.secret ?? '';
          if (paths.length === 0) return { ok: false, error: 'Select an .omnivault file to decrypt.' };
          if (!secret) return { ok: false, error: 'Enter the vault passphrase.' };

          const allOutputs: string[] = [];
          let totalBytes = 0;
          for (const p of paths) {
            const res = await decryptVault(p, secret, req.outputDir, paths.length === 1 ? req.outputPath : undefined);
            allOutputs.push(res.outputPath);
            totalBytes += res.sizeBytes;
          }
          ctx.store.addHistory({
            kind: 'security',
            title: `Decrypted ${allOutputs.length} vault${allOutputs.length === 1 ? '' : 's'}`,
            outputPath: allOutputs[0],
            status: 'completed',
            sizeBytes: totalBytes,
          });
          return {
            ok: true,
            outputPath: allOutputs[0],
            outputPaths: allOutputs,
            sizeBytes: totalBytes,
            message: `Successfully decrypted ${allOutputs.length} vault archive${allOutputs.length === 1 ? '' : 's'}.`,
          };
        }

        case 'shred-file': {
          const paths = req.inputPaths ?? [];
          if (paths.length === 0) return { ok: false, error: 'Select at least one file to shred.' };
          const passes = req.shredPasses ?? 3;
          let wipedBytes = 0;
          let count = 0;
          for (const p of paths) {
            if (!fs.existsSync(p)) continue;
            const res = await shredFileOnDisk(p, passes);
            wipedBytes += res.bytesWiped;
            count++;
          }
          ctx.store.addHistory({
            kind: 'security',
            title: `Shredded ${count} file${count === 1 ? '' : 's'} (${passes}-pass)`,
            status: 'completed',
            sizeBytes: wipedBytes,
          });
          return {
            ok: true,
            sizeBytes: wipedBytes,
            message: `Overwrote (${passes} passes) and deleted ${count} file${count === 1 ? '' : 's'}. Note: on SSDs/flash storage, wear-leveling may retain physical copies.`,
            meta: { passes, count, wipedBytes },
          };
        }

        case 'inspect-metadata': {
          const paths = req.inputPaths ?? [];
          if (paths.length === 0) return { ok: false, error: 'Select at least one file to inspect.' };
          const summaries: MetadataSummary[] = [];
          for (const p of paths) {
            if (!fs.existsSync(p)) continue;
            summaries.push(await inspectFileMetadata(ctx, p));
          }
          const totalTags = summaries.reduce((acc, s) => acc + s.tagCount, 0);
          return {
            ok: true,
            message: `Found ${totalTags} metadata tag${totalTags === 1 ? '' : 's'} across ${summaries.length} file${summaries.length === 1 ? '' : 's'}.`,
            meta: { summaries, totalTags },
          };
        }

        case 'strip-metadata': {
          const paths = req.inputPaths ?? [];
          if (paths.length === 0) return { ok: false, error: 'Select at least one file to scrub.' };
          const cleaned: string[] = [];
          const failed: Array<{ file: string; error: string }> = [];
          for (const p of paths) {
            try {
              const res = await stripFileMetadata(ctx, p, req.backupOriginal !== false);
              cleaned.push(res.outputPath);
            } catch (err) {
              failed.push({ file: path.basename(p), error: err instanceof Error ? err.message : String(err) });
            }
          }
          if (cleaned.length > 0) {
            ctx.store.addHistory({
              kind: 'security',
              title: `Scrubbed metadata from ${cleaned.length} file${cleaned.length === 1 ? '' : 's'}`,
              outputPath: cleaned[0],
              status: 'completed',
            });
          }
          return {
            ok: cleaned.length > 0,
            outputPaths: cleaned,
            outputPath: cleaned[0],
            message:
              failed.length === 0
                ? `Scrubbed metadata from ${cleaned.length} file${cleaned.length === 1 ? '' : 's'}.`
                : `Scrubbed ${cleaned.length}, skipped ${failed.length}: ${failed.map((f) => `${f.file} (${f.error})`).join('; ')}`,
            error: cleaned.length === 0 ? failed[0]?.error || 'No files were scrubbed.' : undefined,
            meta: { cleaned, failed },
          };
        }

        case 'generate-keypair': {
          const keyType = req.keyType === 'rsa' ? 'rsa' : 'ed25519';
          if (keyType === 'ed25519') {
            const pair = crypto.generateKeyPairSync('ed25519', {
              publicKeyEncoding: { type: 'spki', format: 'pem' },
              privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
            });
            return {
              ok: true,
              message: 'Generated Ed25519 keypair locally.',
              meta: { keyType: 'ed25519', publicKey: pair.publicKey, privateKey: pair.privateKey },
            };
          }
          const bits = req.rsaBits === 4096 ? 4096 : 2048;
          const pair = crypto.generateKeyPairSync('rsa', {
            modulusLength: bits,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
          });
          return {
            ok: true,
            message: `Generated RSA-${bits} keypair locally.`,
            meta: { keyType: `rsa-${bits}`, publicKey: pair.publicKey, privateKey: pair.privateKey },
          };
        }

        case 'sign-file': {
          if (!req.privateKeyPem) return { ok: false, error: 'Private key PEM is required.' };
          const filePath = req.inputPaths?.[0];
          const data = filePath && fs.existsSync(filePath)
            ? fs.readFileSync(filePath)
            : Buffer.from(req.text ?? '', 'utf8');
          const keyObj = crypto.createPrivateKey(req.privateKeyPem);
          const isEd = keyObj.asymmetricKeyType === 'ed25519';
          const sig = isEd
            ? crypto.sign(null, data, keyObj)
            : crypto.sign('sha256', data, keyObj);
          const signature = sig.toString('base64');
          return {
            ok: true,
            message: signature,
            meta: { signature, algorithm: isEd ? 'Ed25519' : 'RSA-SHA256' },
          };
        }

        case 'verify-signature': {
          if (!req.publicKeyPem) return { ok: false, error: 'Public key PEM is required.' };
          if (!req.signatureBase64) return { ok: false, error: 'Signature (Base64) is required.' };
          const filePath = req.inputPaths?.[0];
          const data = filePath && fs.existsSync(filePath)
            ? fs.readFileSync(filePath)
            : Buffer.from(req.text ?? '', 'utf8');
          const keyObj = crypto.createPublicKey(req.publicKeyPem);
          const isEd = keyObj.asymmetricKeyType === 'ed25519';
          const sigBuf = Buffer.from(req.signatureBase64.trim(), 'base64');
          const valid = isEd
            ? crypto.verify(null, data, keyObj, sigBuf)
            : crypto.verify('sha256', data, keyObj, sigBuf);
          return {
            ok: true,
            message: valid ? 'Valid signature — data is authentic and unmodified.' : 'Invalid signature — verification failed!',
            meta: { valid, algorithm: isEd ? 'Ed25519' : 'RSA-SHA256' },
          };
        }

        case 'stego-hide': {
          const inputPath = req.inputPaths?.[0];
          if (!inputPath || !fs.existsSync(inputPath)) return { ok: false, error: 'Select a cover image first.' };
          const msg = req.text ?? '';
          if (!msg) return { ok: false, error: 'Enter a secret message to hide.' };
          const ext = path.extname(inputPath);
          const stem = path.basename(inputPath, ext);
          const outPath =
            req.outputPath || path.join(req.outputDir || path.dirname(inputPath), `${stem}_stego.png`);
          const res = await stegoHideMessage(inputPath, msg, outPath);
          return {
            ok: true,
            outputPath: res.outputPath,
            message: `Message hidden in ${path.basename(res.outputPath)} (${res.bitsUsed.toLocaleString()} / ${res.capacityBits.toLocaleString()} LSB bits used).`,
            meta: res,
          };
        }

        case 'stego-extract': {
          const inputPath = req.inputPaths?.[0];
          if (!inputPath || !fs.existsSync(inputPath)) return { ok: false, error: 'Select a PNG stego image.' };
          const res = await stegoExtractMessage(inputPath);
          return {
            ok: true,
            message: res.message,
            meta: res,
          };
        }

        default:
          return { ok: false, error: `Unknown security operation: ${String(req.operation)}` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}
