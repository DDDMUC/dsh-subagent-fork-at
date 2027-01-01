/**
 * Offline verification of this plugin's local buildForkSeed against the harness's own
 * implementation, using real session logs from the running profile.
 *
 * Must run on the Electron runtime of the installed harness (ELECTRON_RUN_AS_NODE=1),
 * because only it can import app.asar packages.
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" verify-seed.cjs <session.v4.jsonl.zstd>...
 *
 * It decompresses the multi-frame zstd container, then for every completed turn, turn
 * start, and a stride sample of every seq, asserts that this plugin's seed is
 * deep-equal to `@deepseek-ai/dsh-session/fork` and structurally sound
 * (contiguous seqs, inherited marker right after the prefix, open tail closed).
 */
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const assert = require('node:assert')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')

const ZSTD_MAGIC = 0xFD2FB528

/** Copy of the backend's structural frame scan (no decompression). */
function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error('invalid frame magic at byte ' + offset)
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) {
        if (checksum) {
          if (buffer.length - offset < 4) return { frames, tornStart: start }
          offset += 4
        }
        break
      }
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

function readSession(file) {
  const buffer = fs.readFileSync(file)
  const scan = scanZstdFrames(buffer)
  const parts = scan.frames.map((range) => zlib.zstdDecompressSync(buffer.subarray(range.start, range.end)))
  const text = parts.join('').toString('utf8')
  const records = text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
  const header = records.find((record) => record.type === 'session')
  const events = records.filter((record) => record.type !== 'session')
  return { header, events, frames: scan.frames.length, torn: scan.tornStart !== undefined }
}

;(async () => {
  const req = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const kernel = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-session/fork')).href)
  const mine = await import(pathToFileURL(path.join(__dirname, 'fork-seed.js')).href)

  let sessions = 0
  let boundaries = 0
  let closerBoundaries = 0
  let toolResultClosers = 0
  let stepClosers = 0
  let turnClosers = 0

  for (const file of process.argv.slice(2)) {
    const { header, events, frames, torn } = readSession(file)
    const seqOk = events.every((event, index) => event.seq === index)
    console.log('FILE ' + path.basename(path.dirname(file)) + '  frames=' + frames + '  torn=' + torn
      + '  events=' + events.length + '  seqContiguous=' + seqOk + '  seeded=' + String(header?.isSeeded))

    const turnEnds = events.filter((event) => event.type === 'turn/end').map((event) => event.seq)
    const turnStarts = events.filter((event) => event.type === 'turn/start').map((event) => event.seq)
    const stride = Math.max(1, Math.ceil(events.length / 300))
    const sample = []
    for (let seq = 0; seq < events.length; seq += stride) sample.push(seq)

    const cuts = [...new Set([...turnEnds, ...turnStarts, ...sample])]
      .filter((boundary) => Number.isInteger(boundary) && boundary >= 0 && boundary < events.length)
    console.log('  completed turns=' + turnEnds.length + '  cuts=' + cuts.length)

    for (const boundary of cuts) {
      const fromKernel = kernel.buildForkSeed(events, boundary)
      const fromMine = mine.buildForkSeed(events, boundary)
      assert.deepStrictEqual(fromMine, fromKernel, 'seed mismatch at boundary ' + boundary)
      assert.equal(fromMine[boundary].seq, boundary, 'prefix ends at boundary')
      assert.equal(fromMine[boundary + 1].type, 'session/end-seed', 'inherited marker follows the prefix')
      assert.equal(fromMine[boundary + 1].seq, boundary + 1, 'inherited marker is contiguous')
      assert.equal(fromMine[boundary + 1].data.inherited, true, 'inherited marker carries inherited:true')
      for (let index = 1; index < fromMine.length; index += 1) {
        assert.equal(fromMine[index].seq, fromMine[index - 1].seq + 1, 'seed seqs stay contiguous')
      }
      const closers = fromMine.slice(boundary + 2)
      if (closers.length > 0) {
        closerBoundaries += 1
        if (closers.at(-1).type !== 'turn/end') throw new Error('open tail not closed at boundary ' + boundary)
        for (const closer of closers) {
          if (closer.type === 'tool/result') toolResultClosers += 1
          else if (closer.type === 'step/end') stepClosers += 1
          else if (closer.type === 'turn/end') turnClosers += 1
        }
      }
      boundaries += 1
    }
    sessions += 1
  }

  console.log('RESULT sessions=' + sessions + ' boundaries=' + boundaries + ' mismatches=0')
  console.log('CLOSERS  open-tail cuts=' + closerBoundaries + '  tool/result=' + toolResultClosers
    + '  step/end=' + stepClosers + '  turn/end=' + turnClosers)
  console.log('VERIFY PASS')
  process.exit(0)
})().catch((error) => {
  console.error('VERIFY FAIL: ' + (error && error.message ? error.message : String(error)))
  process.exit(1)
})
