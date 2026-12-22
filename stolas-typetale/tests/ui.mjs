// Exercise the shipped HTML with the installed TypeTale SDK in a local, offline iframe.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [runtime, chrome] = process.argv.slice(2)
const puppeteer = createRequire(import.meta.url)('puppeteer-core')
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
})
const sdk = join(runtime, 'plugins')
const load = (name) => readFileSync(join(sdk, 'plugin-sdk.' + name), 'utf8')
const sdkURL = (type, data) =>
  'data:' + type + ';base64,' + Buffer.from(data).toString('base64')

async function testPanel(kind) {
  const files = readdirSync(join(root, 'dist')).filter(
    (f) => f.includes('-' + kind + '-v') && f.endsWith('.zip')
  )
  assert.equal(files.length, 1)
  const text = execFileSync(join(runtime, 'python-3.12', 'python.exe'), [
    '-B',
    '-c',
    'import sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))',
    join(root, 'dist', files[0]),
    'stolas_ai_' + kind + '/ui/index.html',
  ]).toString()
  const html = text
    .replace('PLUGIN_SDK_JS', sdkURL('text/javascript', load('js')))
    .replace('PLUGIN_SDK_CSS', sdkURL('text/css', load('css')))
  const video = kind === 'video'
  const model = {
    id: video ? 'sd25-full-per-video' : 'gpt-image-2',
    title: video ? 'Seedance 2.5 Full' : 'GPT Image 2',
    local: video
      ? { images: 'files', videos: 'files', audios: 'files' }
      : { images: 'multipart' },
    quality: video ? [] : ['auto', 'medium', 'high'],
    options: [
      {
        value: video ? '720p' : '1K',
        ratios: ['16:9', '9:16'],
        preferred: true,
        maxImages: 16,
        seconds: [5, 10, 15],
        combinations: [{ maxima: [30, 10, 10], minima: [0, 0, 0], total: 30 }],
      },
    ],
  }
  const errors = []
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewport({ width: 360, height: 920 })
  await page.setContent(
    '<style>body{margin:0}iframe{border:0;width:100%;height:100vh}</style><iframe></iframe>'
  )
  await page.evaluate(
    ({ html, model }) => {
      const frame = document.querySelector('iframe')
      const send = (data) =>
        frame.contentWindow.postMessage(
          { __typetale_plugin: true, ...data },
          '*'
        )
      window.saved = {}
      window.calls = []
      window.addEventListener('message', ({ data }) => {
        if (data.type === 'plugin_ready') {
          send({
            type: 'init_params',
            params: { timeout: 900, poll_interval: 5, max_poll_attempts: 360 },
          })
        }
        if (data.type === 'save_params') {
          Object.assign(window.saved, data.params)
        }
        if (data.type === 'plugin_action') {
          window.calls.push(data.action)
          const connected = data.action === 'connect'
          const result = { ok: true, connected }
          if (connected) {
            Object.assign(result, {
              models: [
                model,
                {
                  ...model,
                  id: 'other',
                  local: {},
                  title: 'very long ID '.repeat(50),
                },
              ],
              account_tag: 'test-binding',
              pending: [],
            })
          }
          send({
            type: 'action',
            action: data.action,
            requestId: data.requestId,
            data: result,
          })
        }
      })
      frame.srcdoc = html
    },
    { html, model }
  )
  const frame = page.frames().find((f) => f.parentFrame())
  await frame.waitForSelector('#connect:enabled')
  await frame.waitForFunction(
    () => document.getElementById('state').textContent === '未连接'
  )
  assert.equal(await frame.$eval('#settings', (el) => el.disabled), true)
  await frame.click('#connect')
  await frame.waitForSelector('#model:enabled')
  // The SDK reflows the panel when the connection hint disappears.
  await frame.locator('#local').click()
  assert.deepEqual(
    await frame.$eval('#model', (el) => Array.from(el.options, (o) => o.value)),
    ['', model.id]
  )
  await frame.select('#model', model.id)
  await frame.select('#aspect_ratio', '9:16')
  if (video) await frame.select('#duration', '10')
  else await frame.select('#quality', 'high')
  await page.waitForFunction(
    () => window.saved.quality === 'high' || window.saved.duration === '10'
  )
  const saved = await page.evaluate(() => window.saved)
  assert.equal(saved.model, model.id)
  assert.equal(saved.account_tag, 'test-binding')
  assert.equal(saved.aspect_ratio, '9:16')
  assert.equal(saved.resolution, model.options[0].value)
  assert.equal(saved.quality || saved.duration, video ? '10' : 'high')
  assert.equal('api_key' in saved, false)
  assert.equal(await frame.$eval('#selected', (el) => el.hidden), false)
  for (const width of [280, 360]) {
    await page.setViewport({ width, height: 920 })
    assert.equal(
      await frame.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      ),
      true
    )
  }
  if (process.env.STOLAS_UI_SHOTS) {
    await page.screenshot({
      path: join(process.env.STOLAS_UI_SHOTS, kind + '.png'),
    })
  }
  await frame.click('#language')
  await frame.waitForFunction(() => document.documentElement.lang === 'en')
  assert.equal(await frame.$eval('#aspect_ratio', (e) => e.value), '9:16')
  assert.equal(
    await frame.$eval('#selected', (e) => e.textContent.includes('{{')),
    false
  )
  await frame.click('#disconnect')
  assert.deepEqual(await page.evaluate(() => window.calls), [
    'refresh',
    'connect',
  ])
  await frame.click('#disconnect')
  await frame.waitForSelector('#settings:disabled')
  assert.deepEqual(await page.evaluate(() => window.calls), [
    'refresh',
    'connect',
    'disconnect',
  ])
  assert.deepEqual(errors, [])
  console.log(
    kind,
    'SDK, selection, preferences, 280/360px, language and disconnect OK'
  )
  await page.close()
}
try {
  await testPanel('image')
  await testPanel('video')
} finally {
  await browser.close()
}
