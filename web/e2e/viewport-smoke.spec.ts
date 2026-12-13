import { expect, test } from '@playwright/test'
import path from 'node:path'

// Routes live after the hash. Addressing them by path instead would still
// load the app - the dev server serves index.html for anything - but every
// case would land on the leaderboard, and five of the six would silently stop
// testing the page they name.
const pages = [
  { name: 'leaderboard', path: '/#/' },
  { name: 'insights', path: '/#/analytics/insights' },
  { name: 'compare', path: '/#/analytics/compare' },
  { name: 'matrix', path: '/#/analytics/matrix' },
  { name: 'confusion', path: '/#/analytics/confusion' },
  { name: 'analyze', path: '/#/analytics/analyze' },
  {
    name: 'entry',
    path: '/#/entry/0.2.0/20261007_qwen3_6_35b_a3b_claudecode',
  },
] as const

test.describe('viewport smoke', () => {
  for (const pageInfo of pages) {
    test(`${pageInfo.name} loads and screenshots`, async ({ page }, testInfo) => {
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(String(err)))

      // Vite HMR keeps connections open; avoid networkidle.
      await page.goto(pageInfo.path, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('navigation').first()).toBeVisible()
      await expect(page.locator('main')).toBeVisible()
      // Data fetch finished (filters appear) or an explicit error is shown.
      await expect(
        page.locator('main .page, main .analytics-page, main .muted, main .error, main p').first(),
      ).toBeVisible({ timeout: 30_000 })

      const shotDir = path.join('e2e', 'screenshots')
      const file = path.join(
        shotDir,
        `${pageInfo.name}__${testInfo.project.name}.png`,
      )
      await page.screenshot({ path: file, fullPage: true })

      expect(
        pageErrors,
        `Unexpected page errors on ${pageInfo.path}:\n${pageErrors.join('\n')}`,
      ).toEqual([])
    })
  }
})

test('clicking a leaderboard row opens its entry page and back returns', async ({
  page,
}) => {
  await page.goto('/#/', { waitUntil: 'domcontentloaded' })
  const row = page.locator('tr.entry-row').first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  const model = (await row.locator('.model-name').innerText()).trim()
  // Click the rank cell, not the model link, to exercise the row handler.
  await row.locator('td').first().click()
  await expect(page).toHaveURL(/#\/entry\/[^/]+\/[^/]+/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(model)
  await expect(page.getByRole('heading', { name: 'Run' })).toBeVisible()
  await page.getByRole('link', { name: '← Leaderboard' }).click()
  await expect(page.locator('tr.entry-row').first()).toBeVisible()
})

test('model metadata and generated entry labels reach the leaderboard', async ({ page }) => {
  await page.goto('/#/', { waitUntil: 'domcontentloaded' })
  const response = await page.request.get('/data/index.json')
  const { submissions } = await response.json()
  const names = submissions.map((s: { name: string }) => s.name)
  // Unique within a benchmark revision, and never qualified by a run id or hash.
  const keyed = submissions.map(
    (s: { name: string; benchmark_revision?: string; benchmark_version: string }) =>
      `${s.benchmark_revision ?? s.benchmark_version}|${s.name}`,
  )
  expect(new Set(keyed).size).toBe(keyed.length)
  for (const name of names) expect(name).not.toMatch(/[0-9a-f]{12,}|preview-/)
  expect(names).toContain('GPT OSS 20B · ReAct · replication')
  expect(names).toContain('Qwen3.5 27B · ReAct · GEPA (d)')
  expect(names).toContain('Qwen3.5 27B · ReAct · GEPA (d+s)')
  const reactEntry = submissions.find((s: { agent_type: string }) => s.agent_type === 'byo.langgraph')
  expect(reactEntry.framework).toBe('ReAct')
  const effort = reactEntry.reasoning_effort ? ` (${reactEntry.reasoning_effort})` : ''
  expect(reactEntry.name).toBe(`${reactEntry.model}${effort} · ReAct`)
  await expect(
    page.locator('tr.entry-row').filter({ hasText: 'ReAct' }).filter({ hasText: reactEntry.model }).first(),
  ).toBeVisible()

  for (const [model, date, modelUrl] of [
    ['Qwen3.8-27B-FP8', '2026-08-13', 'https://huggingface.co/Qwen/Qwen3.8-27B-FP8'],
    ['OTel-2.0-LLM-31B-IT', '2026-07-23', 'https://huggingface.co/farbodtavakkoli/OTel-2.0-LLM-31B-IT'],
  ]) {
    const entry = submissions.find((s: { model: string; framework: string }) => s.model === model && s.framework === 'Claude Code')
    expect(entry.name).toBe(`${model} · Claude Code`)
    expect(entry.submission_name).toBeTruthy()
    const row = page
      .locator('tr.entry-row')
      .filter({ hasText: model })
      .filter({ hasText: 'Claude Code' })
    await expect(row).toContainText('Claude Code')
    // Released is an optional column: hidden until turned on, then remembered.
    // Phones get no column menu, as the optional columns never fit there.
    const columns = page.getByRole('button', { name: /^Columns/ })
    if (await columns.isVisible()) {
      if (!(await row.textContent())?.includes(date)) {
        await columns.click()
        await page.getByLabel('Released', { exact: true }).check()
        await columns.click()
      }
      await expect(row).toContainText(date)
    } else {
      await expect(row).not.toContainText(date)
    }
    await expect(row.locator('span[title*="cost of one task"]')).toContainText('$')
    if (model.startsWith('OTel')) {
      // The vendor logo sits beside the model name at every viewport.
      await expect(row.getByRole('img', { name: 'AT&T' }))
        .toHaveAttribute('src', /providers\/hf\/att\.webp$/)
    }
    await row.locator('.model-name').focus()
    await row.locator('.model-name').press('Enter')
    await expect(page.locator('.lede')).toContainText(entry.name)
    for (const label of ['Trajectories on Hugging Face', 'Model page']) {
      await expect(page.getByRole('link', { name: label, exact: true }).first()).toBeVisible()
    }
    for (const label of ['Code on GitHub', 'Paper / report', 'Project site']) {
      await expect(page.getByRole('link', { name: label, exact: true })).toHaveCount(0)
    }
    await expect(page.locator('h1 a')).toHaveAttribute('href', modelUrl)
    if (model.startsWith('OTel')) {
      const provider = page.getByRole('img', { name: 'AT&T' }).first()
      await provider.scrollIntoViewIfNeeded()
      await expect(provider).toBeVisible()
      await expect.poll(() => provider.evaluate((img) => (img as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0)
      const setting = page.locator('.entry-facts__row')
        .filter({ has: page.getByText('Serving tensor parallel size', { exact: true }) })
      await expect(setting.locator('dd')).toHaveText('4')
      await expect(page.locator('dt').filter({ hasText: /Retry policy|retry_policy/ })).toHaveCount(0)
      const labelBox = await setting.locator('dt').boundingBox()
      const valueBox = await setting.locator('dd').boundingBox()
      expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(valueBox!.x)
    }
    await expect(page.locator('main')).toContainText(entry.submission_name)
    await page.getByRole('link', { name: '← Leaderboard' }).click()
  }
})

test('labels repeated across releases gain the release only in a mixed view', async ({ page }) => {
  await page.goto('/#/analytics/analyze', { waitUntil: 'domcontentloaded' })
  const table = page.locator('main table').last()
  await expect(table).toContainText('Qwen3.5 27B · ReAct')
  await expect(table).not.toContainText('· v0.2')
  const showFilters = page.getByRole('button', { name: 'Show filters' })
  if (await showFilters.isVisible()) await showFilters.click()
  await page.locator('select').first().selectOption('all')
  await expect(table).toContainText('Qwen3.5 27B · ReAct · v0.1')
  await expect(table).toContainText('Qwen3.5 27B · ReAct · v0.2')
  await expect(table).not.toContainText('GPT-5 · ReAct · v0.1')
})

test('a filter takes several values, each kept in the link', async ({ page }) => {
  await page.goto('/#/analytics/insights', { waitUntil: 'domcontentloaded' })
  // The bar renders once data loads; only then is its phone toggle there.
  const count = page.locator('.analytics-filters__count')
  await expect(count).toBeVisible()
  const showFilters = page.getByRole('button', { name: 'Show filters' })
  if (await showFilters.isVisible()) await showFilters.click()
  const before = await count.textContent()

  await page.getByRole('button', { name: 'Model', exact: true }).click()
  const options = page.locator('.multi-select__option')
  const first = (await options.nth(0).locator('.multi-select__text').textContent())!.trim()
  const second = (await options.nth(1).locator('.multi-select__text').textContent())!.trim()
  await options.nth(0).locator('input').check()
  await options.nth(1).locator('input').check()

  await expect(page.getByRole('button', { name: 'Model', exact: true })).toContainText('2 models')
  await expect(count).not.toHaveText(before!)
  const params = new URLSearchParams(page.url().split('?')[1])
  expect(params.getAll('model').sort()).toEqual([first, second].sort())

  // Escape closes the menu; Clear filters empties the list again.
  await page.keyboard.press('Escape')
  await expect(page.locator('.multi-select__menu')).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByRole('button', { name: 'Model', exact: true })).toContainText('All')
})

test('leader cards contain readable model names and exclude unknown costs', async ({ page }, testInfo) => {
  await page.goto('/#/')
  const astra = page.locator('tr.entry-row').filter({ hasText: 'GPT-6 Astra' })
  await expect(astra).toBeVisible()
  await expect(astra).toContainText('None')
  await expect(page.locator('.leader-card--cheap')).not.toContainText('GPT-6 Astra')
  await expect(page.locator('.leaders').getByText('Unverified', { exact: true })).toHaveCount(0)
  await expect(page.locator('.leader-card--best').getByLabel('unverified', { exact: true })).toBeVisible()
  const response = await page.request.get('/data/index.json')
  const { submissions } = await response.json()
  const entry = submissions.find((s: { model_id: string }) => s.model_id === 'gpt-6-astra')
  expect(entry.token_usage_complete).toBe(false)
  expect(entry.task_tokens).toBeNull()
  expect(entry.mean_tokens).toBeNull()
  for (const width of (testInfo.project.name === 'desktop' ? [1280, 1920] : [page.viewportSize()!.width])) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => document.fonts.ready)
    for (const card of await page.locator('.leader-card').all()) {
      const sizes = await card.evaluate((el) => {
        const name = el.querySelector('.leader-card__name')!.getBoundingClientRect()
        const who = el.querySelector('.leader-card__who')!.getBoundingClientRect()
        const value = el.querySelector('.leader-card__value')!.getBoundingClientRect()
        const axis = el.querySelector('.leader-card__axis')!.getBoundingClientRect()
        return { overflow: el.scrollWidth - el.clientWidth, modelWidth: name.width, valueGap: value.left - who.right, belowTitle: value.top - axis.bottom, bottomGap: Math.abs(value.bottom - who.bottom) }
      })
      expect(sizes.overflow).toBeLessThanOrEqual(1)
      expect(sizes.modelWidth).toBeGreaterThan(0)
      expect(sizes.bottomGap).toBeLessThanOrEqual(1)
      expect(sizes.valueGap).toBeGreaterThanOrEqual(0)
      expect(sizes.belowTitle).toBeGreaterThanOrEqual(0)
    }
    await page.screenshot({ path: testInfo.outputPath(`leaders-${width}.png`), fullPage: true, animations: 'disabled' })
    await page.locator('.leaders').screenshot({ path: testInfo.outputPath(`cards-${width}.png`), animations: 'disabled' })
  }
})

test('the audit belongs to the entry only and leaves the ranking score intact', async ({ page }) => {
  const { submissions } = await (await page.request.get('/data/index.json')).json()
  expect(submissions.every((s: object) => !('audit' in s) && !('rca_f1_audited' in s))).toBe(true)
  const entry = submissions[0]
  await page.route('**/data/submissions/*.json', async (route) => {
    const response = await route.fetch()
    const detail = await response.json()
    detail.audit = {
      kb_revision: 'abcdef0123456789'.repeat(4),
      rca_f1_audited: 0.123,
      flagged_trials: {
        task__t01: [{ rule: 'TOOL-POLICY', title: 'Tool outside the allowed set', steps: [4, 8] }],
      },
    }
    await route.fulfill({ response, json: detail })
  })
  await page.goto('/#/')
  await expect(page.locator('tr.entry-row').first()).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/audited|flagged trials/i)
  await page.goto('/#/entry/' + entry.id)
  await expect(page.locator('.entry-stats')).toContainText(entry.mean_rca_f1.toFixed(3))
  const audit = page.locator('.entry-audit')
  await expect(audit).toContainText('Audited RCA F1 · 0.123')
  await audit.locator('summary').click()
  await expect(audit).toContainText('abcdef012345')
  await expect(audit).toContainText('task__t01')
  await expect(audit).toContainText('TOOL-POLICY · Steps 4, 8')
})
