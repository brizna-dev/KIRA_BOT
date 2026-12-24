import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let ffmpegAvailableCache = null;

export async function isFfmpegAvailable() {
  if (ffmpegAvailableCache !== null) return ffmpegAvailableCache;
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    ffmpegAvailableCache = true;
  } catch {
    ffmpegAvailableCache = false;
  }
  return ffmpegAvailableCache;
}

function makeTempPath(ext) {
  const id = crypto.randomBytes(8).toString('hex');
  return path.join(os.tmpdir(), `kira_${Date.now()}_${id}.${ext.replace(/[^a-z0-9]/gi, '')}`);
}

function cleanupFiles(...paths) {
  for (const p of paths) {
    try {
      if (p && fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // Ignore cleanup errors
    }
  }
}

async function ensureFfmpeg() {
  if (!(await isFfmpegAvailable())) {
    throw new Error('ffmpeg no está instalado. En Termux ejecuta: pkg install ffmpeg');
  }
}

export async function mediaToStickerWebp(buffer, { isVideo = false, ext = 'jpg' } = {}) {
  await ensureFfmpeg();
  const inFile = makeTempPath(isVideo ? 'mp4' : ext);
  const outFile = makeTempPath('webp');
  try {
    fs.writeFileSync(inFile, buffer);
    const args = isVideo
      ? [
          '-y', '-i', inFile, '-t', '6',
          '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=12,pad=512:512:-1:-1:color=white@0.0',
          '-loop', '0', '-an', '-vsync', '0', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '60',
          outFile
        ]
      : [
          '-y', '-i', inFile,
          '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:-1:-1:color=white@0.0',
          '-c:v', 'libwebp', '-lossless', '0', '-q:v', '75',
          outFile
        ];
    await execFileAsync('ffmpeg', args, { timeout: 25_000 });
    return fs.readFileSync(outFile);
  } finally {
    cleanupFiles(inFile, outFile);
  }
}

export async function stickerToPng(buffer) {
  await ensureFfmpeg();
  const inFile = makeTempPath('webp');
  const outFile = makeTempPath('png');
  try {
    fs.writeFileSync(inFile, buffer);
    await execFileAsync('ffmpeg', ['-y', '-i', inFile, outFile], { timeout: 15_000 });
    return fs.readFileSync(outFile);
  } finally {
    cleanupFiles(inFile, outFile);
  }
}

export async function mediaToMp3(buffer, ext = 'mp4') {
  await ensureFfmpeg();
  const inFile = makeTempPath(ext);
  const outFile = makeTempPath('mp3');
  try {
    fs.writeFileSync(inFile, buffer);
    await execFileAsync('ffmpeg', ['-y', '-i', inFile, '-vn', '-ar', '44100', '-ac', '2', '-b:a', '128k', outFile], { timeout: 30_000 });
    return fs.readFileSync(outFile);
  } finally {
    cleanupFiles(inFile, outFile);
  }
}

export async function compressMedia(buffer, { isVideo = false, ext = 'jpg' } = {}) {
  await ensureFfmpeg();
  const inFile = makeTempPath(isVideo ? 'mp4' : ext);
  const outFile = makeTempPath(isVideo ? 'mp4' : 'jpg');
  try {
    fs.writeFileSync(inFile, buffer);
    const args = isVideo
      ? ['-y', '-i', inFile, '-vcodec', 'libx264', '-crf', '32', '-preset', 'veryfast', '-acodec', 'aac', '-b:a', '96k', outFile]
      : ['-y', '-i', inFile, '-q:v', '8', outFile];
    await execFileAsync('ffmpeg', args, { timeout: 45_000 });
    const out = fs.readFileSync(outFile);
    return { buffer: out, originalSize: buffer.length, compressedSize: out.length, ext: isVideo ? 'mp4' : 'jpg' };
  } finally {
    cleanupFiles(inFile, outFile);
  }
}
