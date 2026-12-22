;(function () {
  'use strict'
  const byId = (id) => document.getElementById(id)
  const sdk = window.PluginSDK
  const video = document.documentElement.dataset.kind === 'video'
  const i18n = window.i18next.createInstance()
  const resources = JSON.parse(byId('resources').textContent)
  i18n.init({
    resources,
    lng: 'zh',
    fallbackLng: 'en',
    keySeparator: false,
    nsSeparator: false,
    initImmediate: false,
    interpolation: { escapeValue: false },
  })
  const t = i18n.t.bind(i18n)
  let config = {}
  let connected = false
  let hasCredential = false
  let account = ''
  let models = []
  let pending = []
  let busy = false
  let confirming = null
  const advanced = ['timeout', 'poll_interval', 'max_poll_attempts']

  function notice(text, error = false) {
    const el = byId('notice')
    el.hidden = !text
    el.textContent = text
    el.dataset.error = String(error)
  }

  function save(changes) {
    Object.assign(config, changes)
    sdk.saveParams(changes)
  }

  function controls() {
    byId('account').classList.toggle('online', connected)
    byId('state').textContent = t(connected ? 'Connected' : 'Not connected')
    byId('connect').textContent = t(
      connected ? 'Change API key' : 'Connect to Stolas'
    )
    byId('connect').classList.toggle('primary', !connected)
    byId('refresh').classList.toggle('primary', connected)
    byId('disconnect').hidden = !hasCredential
    byId('help').hidden = connected
    byId('account').setAttribute('aria-busy', String(busy))
    for (const button of document.querySelectorAll('button'))
      button.disabled = busy
    byId('pending').disabled = busy || !connected
    byId('settings').disabled = busy || !connected || !models.length
    byId('advanced').disabled = busy
  }

  function options(id, items, selected) {
    const el = byId(id)
    el.replaceChildren(
      ...items.map(([value, label]) => new Option(label, value))
    )
    if (items.some(([value]) => String(value) === String(selected)))
      el.value = String(selected)
    return el.value
  }

  function chooseSettings(model, changed) {
    const preferred =
      model.options.find((item) => item.preferred) || model.options[0]
    const resolution = options(
      'resolution',
      model.options.map((item) => [
        item.value,
        item.value || t('Model default'),
      ]),
      changed === 'model' ? preferred.value : config.resolution
    )
    const option = model.options.find((item) => item.value === resolution)
    const ratios = option.ratios.map((r) => [
      r,
      r === 'auto' ? t('Automatic') : r,
    ])
    const adaptive = ratios.find((r) => r[0] === 'adaptive')
    if (adaptive) adaptive[1] = t('Adaptive')
    if (!ratios.length) ratios.push(['', t('Model default')])
    const ratio = options('aspect_ratio', ratios, config.aspect_ratio)
    const values = {
      model: model.id,
      account_tag: account,
      resolution,
      aspect_ratio: ratio,
    }
    byId('modelId').textContent = model.id
    byId('selected').hidden = false
    byId('aspect_ratio').disabled = !option.ratios.length
    const labels = {
      images: 'Image',
      videos: 'Video',
      audios: 'Audio',
      first_frame: 'First and last frames',
    }
    const types = Object.keys(labels)
      .filter((field) => model.local[field])
      .map((field) => t(labels[field]))
    byId('inputModes').textContent = types.length
      ? t('Local inputs · {{types}}', { types: types.join(' / ') })
      : t('Text prompts only for local projects')
    let limits = []
    if (video) {
      const durations = option.seconds.map((n) => [
        String(n),
        t('{{n}} s', { n }),
      ])
      values.duration = options(
        'duration',
        [['scene', t('Scene duration')], ...durations],
        config.duration
      )
      byId('sceneHint').hidden = values.duration !== 'scene'
      const [lo, hi] = [option.seconds[0], option.seconds.at(-1)]
      limits.push(
        option.seconds.length === hi - lo + 1
          ? t('{{lo}}–{{hi}} s', { lo, hi })
          : durations.map((pair) => pair[1]).join(' / ')
      )
      if (types.length) {
        const combinations = option.combinations.map((row) => {
          const parts = ['images', 'videos', 'audios'].flatMap((type, i) => {
            if (!model.local[type] || !row.maxima[i]) return []
            const min = row.minima?.[i] || 0
            return [t(labels[type]) + ' ' + min + '–' + row.maxima[i]]
          })
          parts.push(t('{{n}} inputs in total', { n: row.total }))
          return parts.join(' · ')
        })
        limits.push(combinations.join(' ' + t('or') + ' '))
        for (const [type, seconds] of Object.entries(
          model.totalSeconds || {}
        )) {
          if (model.local[type])
            limits.push(
              t('{{type}} up to {{seconds}} s total', {
                type: t(labels[type]),
                seconds,
              })
            )
        }
        if (model.audioNeedsVisual && model.local.audios)
          limits.push(t('Audio needs an image or video.'))
      }
    } else {
      byId('qualityField').hidden = !model.quality.length
      values.quality = options(
        'quality',
        [
          ['default', t('Model default')],
          ...model.quality.map((q) => [
            q,
            q === 'auto' ? t('Automatic') : t(q),
          ]),
        ],
        config.quality
      )
      if (types.length) {
        if (option.maxImages != null)
          limits.push(t('Up to {{n}} images', { n: option.maxImages }))
        limits.push(t('JPEG, PNG or WebP'))
      }
    }
    if (!types.length)
      limits.push(
        t(
          'This model cannot upload local files. Change models to use local references.'
        )
      )
    byId('limits').textContent = limits.join(' · ')
    if (changed) save(values)
    byId('summary').textContent = t('Saved for new jobs')
  }

  function renderModels() {
    const query = byId('search').value.toLowerCase().trim()
    const filtered = models.filter(
      (m) =>
        (!byId('local').checked || m.local.images) &&
        (m.title + ' ' + m.id).toLowerCase().includes(query)
    )
    const items = filtered.map((m) => [
      m.id,
      filtered.some((item) => item !== m && item.title === m.title)
        ? m.title + ' · ' + m.id
        : m.title,
    ])
    items.unshift([
      '',
      t(
        filtered.length || !connected ? 'Select a model' : 'No matching models'
      ),
    ])
    const selected = config.account_tag === account ? config.model : ''
    const model = models.find((item) => item.id === selected)
    const valid = model?.options.some(
      (o) =>
        o.value === config.resolution &&
        (o.ratios.length
          ? o.ratios.includes(config.aspect_ratio)
          : !config.aspect_ratio) &&
        (video ||
          !config.quality ||
          config.quality === 'default' ||
          model.quality.includes(config.quality)) &&
        (!video ||
          config.duration === 'scene' ||
          o.seconds.includes(Number(config.duration)))
    )
    options('model', items, valid ? selected : '')
    byId('model').options[0].disabled = true
    byId('selected').hidden = !valid
    if (valid) chooseSettings(model)
    if (connected && !models.length)
      notice(
        t(
          'No compatible models are enabled for this key. Check the group on Stolas.'
        ),
        true
      )
    else if (connected && config.model && !selected)
      notice(
        t('Your key changed. Select a model to confirm the new account.'),
        true
      )
    else if (connected && selected && !valid)
      notice(t('No longer available. Choose a model again.'), true)
  }

  function confirmAction(button, action, label, hint) {
    if (confirming?.button === button) {
      cancelConfirmation()
      action()
      return
    }
    cancelConfirmation()
    confirming = {
      button,
      label: button.textContent,
      timer: setTimeout(cancelConfirmation, 12000),
    }
    button.textContent = t(label)
    notice(t(hint), true)
  }

  function cancelConfirmation() {
    if (!confirming) return
    clearTimeout(confirming.timer)
    confirming.button.textContent = confirming.label
    confirming = null
    notice('')
  }

  function renderJobs() {
    byId('jobCount').textContent = pending.length
    byId('records').replaceChildren()
    for (const item of pending) {
      const line = document.createElement('article')
      const title = document.createElement('strong')
      title.textContent = item.name + ' · ' + item.model
      const code = document.createElement('code')
      code.textContent =
        item.task ||
        t('No task ID. Check your Stolas history before trying again.')
      const actions = document.createElement('div')
      actions.className = 'actions'
      if (item.task) {
        const recover = document.createElement('button')
        recover.type = 'button'
        recover.textContent = t('Retrieve')
        recover.onclick = () => run('recover', { slot: item.slot })
        actions.append(recover)
      }
      const discard = document.createElement('button')
      discard.type = 'button'
      discard.className = 'warn'
      discard.textContent = t('Remove record')
      discard.onclick = () =>
        confirmAction(
          discard,
          () => run('discard', { slot: item.slot, confirm: true }),
          'Confirm removal',
          'This will remove the local record only. It will not cancel the job. Confirm after checking Stolas.'
        )
      actions.append(discard)
      line.append(title, code, actions)
      byId('records').append(line)
    }
    if (!pending.length) byId('records').textContent = t('No pending jobs')
  }

  function translate() {
    const zh = i18n.language === 'zh'
    document.documentElement.lang = zh ? 'zh-CN' : 'en'
    byId('language').textContent = zh ? 'EN' : '中文'
    byId('language').setAttribute('aria-label', t('Change language'))
    byId('kind').textContent = t(
      video ? 'Video generation' : 'Image generation'
    )
    for (const el of document.querySelectorAll('[data-t]'))
      el.textContent = t(el.dataset.t)
    byId('search').placeholder = t(byId('search').dataset.placeholder)
    byId('search').setAttribute('aria-label', byId('search').placeholder)
    renderModels()
    renderJobs()
  }

  async function run(action, data = {}) {
    if (busy) return
    cancelConfirmation()
    busy = true
    controls()
    let hint = 'Checking Stolas…'
    if (action === 'connect') hint = 'Enter the API key in the Windows dialog…'
    if (action === 'recover') hint = 'Checking and downloading…'
    notice(t(hint))
    try {
      const result = await sdk.sendAction(action, data, {
        timeoutMs: ['connect', 'recover'].includes(action) ? 200000 : 55000,
      })
      if (!result?.ok) {
        if (action === 'refresh' && result?.has_credential) {
          hasCredential = true
          connected = false
          models = []
          renderModels()
        }
        notice(
          result?.error || t('Could not reach the plugin. Try refreshing.'),
          true
        )
        return
      }
      connected = result.connected
      hasCredential = connected
      if (!connected || result.account_tag !== account) models = []
      account = result.account_tag || ''
      pending = result.pending || []
      if (result.models) {
        models = result.models.sort(
          (a, b) =>
            Number(!!b.local.images) - Number(!!a.local.images) ||
            a.title.localeCompare(b.title)
        )
        byId('search').value = ''
        byId('local').checked = false
      }
      notice(result.message || '')
      renderModels()
      renderJobs()
    } catch {
      notice(t('Could not reach the plugin. Try refreshing.'), true)
    } finally {
      busy = false
      controls()
    }
  }

  for (const el of document.querySelectorAll('[data-medium]')) {
    el.hidden = el.dataset.medium !== document.documentElement.dataset.kind
  }
  translate()
  byId('state').textContent = t('Waiting for TypeTale')
  if (!sdk?.onReady || !sdk?.sendAction || !sdk?.saveParams || !sdk?.onAction) {
    notice(t('Open these settings inside TypeTale.'), true)
    return
  }
  for (const action of [
    'connect',
    'refresh',
    'pending',
    'recover',
    'discard',
    'disconnect',
  ]) {
    sdk.onAction(action, (result) => {
      if (!busy && result?.ok === false) notice(result.error, true)
    })
  }
  for (const id of ['connect', 'refresh', 'pending'])
    byId(id).onclick = () => run(id)
  byId('disconnect').onclick = () =>
    confirmAction(
      byId('disconnect'),
      () => run('disconnect', { confirm: true }),
      'Confirm disconnect',
      'Both plugins will be disconnected. This does not revoke the key on Stolas.'
    )
  byId('language').onclick = async () => {
    cancelConfirmation()
    const language = i18n.language === 'zh' ? 'en' : 'zh'
    await i18n.changeLanguage(language)
    save({ language })
    translate()
    controls()
  }
  byId('search').oninput = renderModels
  byId('local').onchange = renderModels
  for (const field of [
    'model',
    'resolution',
    'aspect_ratio',
    'quality',
    'duration',
  ]) {
    byId(field).onchange = () => {
      const current = models.find(
        (item) =>
          item.id === (field === 'model' ? byId('model').value : config.model)
      )
      if (!current) return
      config[field] = byId(field).value
      notice('')
      chooseSettings(current, field)
    }
  }
  for (const key of advanced) {
    const input = byId(key)
    input.onchange = () => {
      if (input.reportValidity()) save({ [key]: input.valueAsNumber })
      else input.value = config[key]
    }
  }
  byId('image_mode').onchange = () =>
    save({ image_mode: byId('image_mode').value })
  sdk.onReady(async (params) => {
    config = {
      timeout: video ? 1800 : 900,
      poll_interval: 5,
      max_poll_attempts: 360,
      ...params,
    }
    for (const key of advanced) byId(key).value = config[key]
    byId('image_mode').value = config.image_mode || 'sync'
    await i18n.changeLanguage(config.language === 'en' ? 'en' : 'zh')
    translate()
    await run('refresh')
  })
})()
