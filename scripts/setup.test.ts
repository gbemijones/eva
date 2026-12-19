// Download safety tests for scripts/setup.sh (release plan, phase 1). They run the real script
// against a local HTTP server with small fake model files, so failures can be forced without
// downloading the real models.
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SETUP = resolve(__dirname, 'setup.sh')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

type Mode = { dropFirstAfter?: number; noRanges?: boolean; fail500Once?: boolean }
let server: Server
let base = ''
let files: Record<string, Buffer> = {}
let mode: Mode = {}
let log: Array<{ path: string; range?: string }> = []

beforeEach(async () => {
  files = {}
  mode = {}
  log = []
  let dropped = false
  let failed = false
  server = createServer((req: IncomingMessage, res) => {
    const path = req.url ?? '/'
    log.push({ path, range: req.headers.range })
    const body = files[path]
    if (!body) return res.writeHead(404).end()
    if (mode.fail500Once && !failed) {
      failed = true
      return res.writeHead(500).end()
    }
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '')
    if (m && !mode.noRanges) {
      const start = Number(m[1])
      res.writeHead(206, { 'Content-Length': body.length - start, 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}` })
      return res.end(body.subarray(start))
    }
    res.writeHead(200, { 'Content-Length': body.length })
    if (mode.dropFirstAfter && !dropped) {
      dropped = true
      res.write(body.subarray(0, mode.dropFirstAfter), () => res.destroy()) // connection lost mid-download
      return
    }
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => new Promise<void>((r) => server.close(() => r())))

/** A models folder and manifest: one plain file (group asr) and one archive with one member (group kws). */
function fixture(opts: { badHash?: boolean; corruptArchive?: boolean; hugeSize?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eva-setup-'))
  const models = join(dir, 'models')
  const model = Buffer.alloc(300_000, 7)
  files['/asr/model.onnx'] = model
  const src = join(dir, 'src')
  mkdirSync(join(src, 'kws-pack'), { recursive: true })
  const member = Buffer.from('tokens for the wake word\n'.repeat(400))
  writeFileSync(join(src, 'kws-pack', 'tokens.txt'), member)
  execFileSync('tar', ['-cjf', join(dir, 'kws.tar.bz2'), '-C', src, 'kws-pack'])
  const archive = opts.corruptArchive ? Buffer.from('this is not a bzip2 archive at all') : readFileSync(join(dir, 'kws.tar.bz2'))
  files['/kws.tar.bz2'] = archive
  const row = (...c: Array<string | number>): string => c.join('\t')
  const manifest = [
    '# test manifest',
    row('asr', 'file', opts.hugeSize ? 10 ** 15 : model.length, opts.badHash ? 'f'.repeat(64) : sha(model), `${base}/asr/model.onnx`, 'asr/model.onnx'),
    row('kws', 'archive', archive.length, sha(archive), `${base}/kws.tar.bz2`, '-'),
    row('kws', 'member', member.length, sha(member), 'kws-pack/tokens.txt', 'kws/tokens.txt'),
    // vad and speaker are required groups: give them present files so the tests focus on asr and kws
    row('vad', 'file', 3, sha(Buffer.from('vad')), `${base}/vad`, 'vad/v'),
    row('speaker', 'file', 3, sha(Buffer.from('spk')), `${base}/spk`, 'speaker/s')
  ].join('\n')
  const manifestFile = join(dir, 'models.tsv')
  writeFileSync(manifestFile, manifest + '\n')
  for (const [p, c] of [['vad/v', 'vad'], ['speaker/s', 'spk']]) {
    mkdirSync(join(models, p, '..'), { recursive: true })
    writeFileSync(join(models, p), c)
  }
  return { models, manifestFile, model, member }
}

function run(f: { models: string; manifestFile: string }): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      'zsh',
      [SETUP, '--models-only', '--yes'],
      { env: { ...process.env, EVA_MODELS_DIR: f.models, EVA_MODEL_MANIFEST: f.manifestFile }, timeout: 60_000 },
      (err, stdout, stderr) => done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr })
    )
  })
}

const leftovers = (models: string): string[] => (existsSync(join(models, '.downloads')) ? readdirSync(join(models, '.downloads')) : [])

describe('setup.sh model downloads', () => {
  it('1. fresh download: installs and verifies a file and an archive member, leaves nothing behind', async () => {
    const f = fixture()
    const r = await run(f)
    expect(r.code, r.out).toBe(0)
    expect(readFileSync(join(f.models, 'asr/model.onnx')).equals(f.model)).toBe(true)
    expect(readFileSync(join(f.models, 'kws/tokens.txt')).equals(f.member)).toBe(true)
    expect(leftovers(f.models)).toEqual([])
  })

  it('2. connection lost mid-download, then resumed with a range request', async () => {
    const f = fixture()
    mode = { dropFirstAfter: 100_000 }
    const r = await run(f)
    expect(r.code, r.out).toBe(0)
    expect(readFileSync(join(f.models, 'asr/model.onnx')).equals(f.model)).toBe(true)
    expect(log.some((l) => l.path === '/asr/model.onnx' && l.range === 'bytes=100000-')).toBe(true)
  })

  it('3. a server that cannot resume: the file is downloaded again from the start', async () => {
    const f = fixture()
    mode = { dropFirstAfter: 100_000, noRanges: true }
    const r = await run(f)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('cannot resume')
    expect(readFileSync(join(f.models, 'asr/model.onnx')).equals(f.model)).toBe(true)
  })

  it('4. checksum mismatch: nothing installed, the download is discarded', async () => {
    const f = fixture({ badHash: true })
    const r = await run(f)
    expect(r.code).toBe(1)
    expect(r.out).toContain('did not match its checksum')
    expect(existsSync(join(f.models, 'asr/model.onnx'))).toBe(false)
    expect(leftovers(f.models).filter((n) => n.endsWith('.part'))).toEqual([])
  }, 20_000) // three attempts with pauses

  it('5. corrupt archive with a matching hash: unpacking fails and the existing member is kept', async () => {
    const f = fixture({ corruptArchive: true })
    mkdirSync(join(f.models, 'kws'), { recursive: true })
    writeFileSync(join(f.models, 'kws/tokens.txt'), 'old but present')
    const r = await run(f)
    expect(r.code).toBe(1)
    expect(r.out).toContain('could not be unpacked')
    expect(readFileSync(join(f.models, 'kws/tokens.txt'), 'utf8')).toBe('old but present')
  })

  it('6. a failed request is retried', async () => {
    const f = fixture()
    mode = { fail500Once: true }
    const r = await run(f)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('retrying')
  })

  it('7. existing valid models are not downloaded again or touched', async () => {
    const f = fixture()
    expect((await run(f)).code).toBe(0)
    const mtime = statSync(join(f.models, 'asr/model.onnx')).mtimeMs
    log = []
    const r = await run(f)
    expect(r.code).toBe(0)
    expect(log).toEqual([])
    expect(statSync(join(f.models, 'asr/model.onnx')).mtimeMs).toBe(mtime)
  })

  it('8. not enough disk space: stops before downloading anything', async () => {
    const f = fixture({ hugeSize: true })
    const r = await run(f)
    expect(r.code).toBe(1)
    expect(r.out).toContain('not enough free disk space')
    expect(log).toEqual([])
  })

  it('9. interrupted during install: the next run cleans up and finishes without downloading again', async () => {
    const f = fixture()
    const dl = join(f.models, '.downloads')
    mkdirSync(join(dl, 'x-stale'), { recursive: true })
    writeFileSync(join(dl, sha(f.model)), f.model) // verified download that was never moved into place
    mkdirSync(join(f.models, 'asr'), { recursive: true })
    writeFileSync(join(f.models, 'asr/model.onnx.new'), 'half moved')
    const r = await run(f)
    expect(r.code, r.out).toBe(0)
    expect(readFileSync(join(f.models, 'asr/model.onnx')).equals(f.model)).toBe(true)
    expect(existsSync(join(f.models, 'asr/model.onnx.new'))).toBe(false)
    expect(log.filter((l) => l.path === '/asr/model.onnx')).toEqual([])
    expect(leftovers(f.models)).toEqual([])
  })
})
