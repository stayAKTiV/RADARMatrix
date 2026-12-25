/**
 * Real ffmpeg render tests.
 *
 * These encode actual video, so they only run where video encoding is
 * permitted. They are skipped (not faked) everywhere else, and the skip is
 * reported by the test runner.
 *
 * Run with:  RADARMATRIX_ALLOW_VIDEO_ENCODE=1 node --test tests/naruto-shorts-render.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

import { buildVerticalFilter, renderShort, qualityControl, probe, SHORT_SPEC } from '../apps/naruto-fight-archive/src/render.mjs';

const ENABLED = process.env.RADARMATRIX_ALLOW_VIDEO_ENCODE === '1';
const skip = ENABLED ? false : 'video encoding is not permitted in this environment (set RADARMATRIX_ALLOW_VIDEO_ENCODE=1)';

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}: ${stderr.slice(-800)}`))));
  });
}

test('render: the vertical filter crops to 9:16 for wide and tall sources', () => {
  const wide = buildVerticalFilter({ width: 1920, height: 1080 });
  assert.match(wide, /crop=608:1080/);
  assert.match(wide, /scale=1080:1920/);
  const tall = buildVerticalFilter({ width: 1080, height: 1920 });
  assert.match(tall, /crop=1080:1920/);
});

test('render: a synthetic source renders to a real 1080x1920 Short that passes QC', { skip }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-render-'));
  try {
    const source = join(dir, 'source.mp4');
    const output = join(dir, 'short.mp4');

    // Synthetic test pattern + tone. Generated, not copyrighted footage.
    await run('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', source,
    ]);

    const sourceInfo = await probe(source);
    assert.equal(sourceInfo.video.width, 1280);
    assert.ok(sourceInfo.audio, 'synthetic source must have audio');

    await renderShort({ sourcePath: source, outputPath: output, startSec: 1, endSec: 9 });

    const info = await probe(output);
    assert.equal(info.video.width, SHORT_SPEC.width);
    assert.equal(info.video.height, SHORT_SPEC.height);
    assert.equal(info.video.codec, 'h264');
    assert.equal(info.audio.codec, 'aac');
    assert.ok(info.durationSec >= 7.5 && info.durationSec <= 9.5, `duration was ${info.durationSec}`);
    assert.ok((await stat(output)).size > 10_000);

    const qc = await qualityControl(output, { expectedDurationSec: 8 });
    const failed = qc.checks.filter((c) => !c.passed);
    assert.deepEqual(failed, [], `QC failed: ${JSON.stringify(failed)}`);
    assert.equal(qc.passed, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('render: refuses a scene shorter than the minimum instead of padding it', { skip }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-render-short-'));
  try {
    const source = join(dir, 'source.mp4');
    await run('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', source,
    ]);
    await assert.rejects(
      () => renderShort({ sourcePath: source, outputPath: join(dir, 'out.mp4'), startSec: 0, endSec: 3 }),
      /below the 8s minimum/
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('render: refuses a source with no audio stream', { skip }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rm-render-noaudio-'));
  try {
    const source = join(dir, 'silent.mp4');
    await run('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=10',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', source,
    ]);
    await assert.rejects(
      () => renderShort({ sourcePath: source, outputPath: join(dir, 'out.mp4'), startSec: 0, endSec: 9 }),
      /no audio stream/
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
