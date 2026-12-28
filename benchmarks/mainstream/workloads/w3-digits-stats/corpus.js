'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const SAMPLE_PATH = path.join(REPO_ROOT, 'examples/statistics/sample.txt');

function getCases() {
  const sampleBytes = fs.readFileSync(SAMPLE_PATH);
  return [
    {
      id: 'empty',
      bytes: Buffer.alloc(0),
      expected: { status: 'ok', stdout: 'bytes=0 digits=0 digitSum=0' },
    },
    {
      id: 'sample_txt',
      bytes: sampleBytes,
      expected: { status: 'ok', stdout: 'bytes=10 digits=4 digitSum=12' },
    },
    {
      id: 'ascii_boundary',
      bytes: Buffer.from([47, 48, 57, 58]),
      expected: { status: 'ok', stdout: 'bytes=4 digits=2 digitSum=9' },
    },
    {
      id: 'utf8_multibyte',
      bytes: Buffer.from('café-42-東京-9\n', 'utf8'),
      expected: { status: 'ok', stdout: 'bytes=18 digits=3 digitSum=15' },
    },
    {
      id: 'raw_binary',
      bytes: Buffer.from([255, 0, 192, 175, 128, 49, 57]),
      expected: { status: 'ok', stdout: 'bytes=7 digits=2 digitSum=10' },
    },
    {
      id: 'boundary_256_nines',
      bytes: Buffer.alloc(256, 57),
      expected: { status: 'ok', stdout: 'bytes=256 digits=256 digitSum=2304' },
    },
    {
      id: 'boundary_256_ff',
      bytes: Buffer.alloc(256, 255),
      expected: { status: 'ok', stdout: 'bytes=256 digits=0 digitSum=0' },
    },
    {
      id: 'reject_257_bytes',
      bytes: Buffer.alloc(257, 57),
      expected: { status: 'error', code: 'InputLimit' },
    },
  ];
}

function writeFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const cases = getCases();
  const written = [];
  for (const item of cases) {
    const filePath = path.join(dir, item.id + '.bin');
    fs.writeFileSync(filePath, item.bytes);
    written.push({ ...item, filePath });
  }
  return written;
}

module.exports = { getCases, writeFixtures, SAMPLE_PATH };
