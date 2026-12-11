import './style.css'
import {
  KEY,
  readLedger,
  saveEvidence,
  reviewBudget,
  publishReport,
  withdrawReview,
  latestWithdrawalOutcome,
  natureLabel,
  isReviewWithdrawn,
  formatLedgerTime,
} from './ledger.js'
import { captureTarget } from './measurement.js'

const TARGETS = {
  graph: () => import('./targets/graph.js'),
  compat: () => import('./targets/compat.js'),
  catalogue: () => import('./targets/catalogue.js'),
}

const captureForm = document.querySelector('#capture-form')
const evidenceSelect = document.querySelector('#evidence-select')
const reviewSelect = document.querySelector('#review-select')
const reportList = document.querySelector('#report-list')
const reviewsList = document.querySelector('#reviews')
const withdrawStatus = document.querySelector('#withdraw-status')
const withdrawResult = document.querySelector('#withdraw-result')

function setStatus(id, message) {
  document.getElementById(id).textContent = message
}

function shortId(id) {
  return typeof id === 'string' && id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id
}

function createElement(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function reflectEvidence() {
  const record = readLedger().evidence.find(item => item.id === evidenceSelect.value)
  const result = document.querySelector('#result')
  const body = document.querySelector('#resources')
  body.replaceChildren()
  result.replaceChildren()
  if (!record) return

  const title = createElement('strong', 'evidence-title',
    `${record.registration} · ${record.label} · ${record.transferred} B · ${natureLabel(record)}`)
  const facts = document.createElement('ul')
  for (const fact of record.facts ?? []) {
    facts.append(createElement('li', null, fact))
  }
  result.append(title, facts)

  for (const resource of record.resources ?? []) {
    const row = body.insertRow()
    const path = new URL(resource.url).pathname
    const values = [path, resource.initiator, resource.started, resource.ended, resource.transferred, resource.body]
    for (const value of values) row.insertCell().textContent = value
  }
}

function targetText(item) {
  const label = item.targetLabel ?? item.target ?? '取证入口'
  return item.target && label !== item.target ? `${label}（${item.target}）` : label
}

function reviewOptionLabel(item) {
  const state = isReviewWithdrawn(item) ? '已撤回' : item.approved ? '已通过' : '超限'
  return `${item.registration} · ${targetText(item)} · ${item.natureLabel ?? natureLabel(item)} · ${item.transferred} / ${item.limit ?? '?'} B · ${state}`
}

function renderReviews(state) {
  reviewsList.replaceChildren()
  if (state.reviews.length === 0) {
    reviewsList.append(createElement('li', 'empty-hint', '还没有预算复核：先采集一条入口记录，再选择该采集进行预算复核。'))
    return
  }

  for (const item of state.reviews) {
    const withdrawn = isReviewWithdrawn(item)
    const li = createElement('li', 'review-row')
    li.dataset.reviewId = item.id

    const head = createElement('div', 'review-head')
    const core = createElement('span', 'review-core',
      `${item.registration} · ${targetText(item)} · ${item.transferred} / ${item.limit ?? '?'} B · ${item.approved ? '通过' : '超限'}`)
    head.append(core)

    const natureBadge = createElement('span', `badge badge-nature nature-${item.nature ?? 'unknown'}`,
      item.natureLabel ?? natureLabel(item))
    head.append(natureBadge)

    if (withdrawn) {
      head.append(createElement('span', 'badge badge-withdrawn',
        `已撤回${item.withdrawnAt ? ` · ${formatLedgerTime(item.withdrawnAt)}` : ''}`))
    } else if (item.approved) {
      head.append(createElement('span', 'badge badge-approved', '批准有效'))
    } else {
      head.append(createElement('span', 'badge badge-overlimit', '未通过'))
    }
    li.append(head)

    const meta = createElement('div', 'review-meta',
      `复核编号 ${item.id}${item.createdAt ? ` · ${formatLedgerTime(item.createdAt)}` : ''}`)
    li.append(meta)

    if (item.approved && !withdrawn) {
      const actions = createElement('div', 'review-actions')
      const withdrawButton = createElement('button', 'withdraw-button', '撤回批准')
      withdrawButton.type = 'button'
      withdrawButton.dataset.withdrawReviewId = item.id
      withdrawButton.setAttribute('aria-label', `撤回 ${item.registration} 的这笔预算批准（复核 ${shortId(item.id)}）`)
      withdrawButton.addEventListener('click', () => handleWithdraw(item.id, withdrawButton))
      actions.append(withdrawButton)
      li.append(actions)
    }

    reviewsList.append(li)
  }
}

function renderReports(state) {
  reportList.replaceChildren()
  if (state.reports.length === 0) {
    reportList.append(createElement('li', 'empty-hint', '还没有签发报告：选择一笔已通过且未撤回的预算复核后签发。'))
    return
  }

  // 最新签发的排在最前，但同一复核的回执编号始终只有一个。
  const reports = [...state.reports].sort((a, b) => String(b.issuedAt ?? '').localeCompare(String(a.issuedAt ?? '')))
  for (const item of reports) {
    const li = createElement('li', 'report-row')
    li.dataset.reportId = item.id
    li.dataset.reviewId = item.reviewId

    const head = createElement('div', 'report-head')
    const core = createElement('span', 'report-core',
      `${item.registration} · ${targetText(item)} · ${item.transferred} B · 签发编号 ${item.id}`)
    head.append(core)
    head.append(createElement('span', `badge badge-nature nature-${item.nature ?? 'unknown'}`,
      item.natureLabel ?? natureLabel(item)))
    head.append(createElement('span', 'badge badge-valid', '有效报告'))
    li.append(head)

    const meta = createElement('div', 'report-meta')
    meta.append(
      createElement('span', null, `凭据编号 `),
      createElement('code', 'receipt-id', item.id),
      createElement('span', null, ` · 对应复核 ${shortId(item.reviewId)}`),
      item.issuedAt ? createElement('span', null, ` · 签发于 ${formatLedgerTime(item.issuedAt)}`) : null,
    )
    li.append(meta)
    reportList.append(li)
  }
}

function renderWithdrawalPanel(state) {
  const outcome = latestWithdrawalOutcome(state)
  withdrawResult.replaceChildren()
  if (!outcome) {
    withdrawStatus.textContent = ''
    return
  }

  const { review, kind, receipt, sibling } = outcome
  const card = createElement('div', `outcome-card outcome-${kind}`)
  card.dataset.outcomeKind = kind
  const heading = createElement('p', 'outcome-heading')

  if (kind === 'completed') {
    heading.textContent = `撤回已生效：签发已经完成，报告 ${receipt.id} 仍然有效、不作废`
    card.append(heading)
    card.append(createElement('p', 'outcome-body',
      `该复核对应 ${receipt.natureLabel ?? natureLabel(receipt)}（${receipt.transferred} B）的报告编号 ${receipt.id} 已在签发列表中可查；撤回批准不会删除或作废已生效报告，也不会为同一笔复核再签出第二份报告。`))
  } else if (kind === 'sibling-active') {
    heading.textContent = '撤回已生效：还有一笔原批准在办，可继续签发'
    card.append(heading)
    card.append(createElement('p', 'outcome-body',
      `被撤回的是 ${review.natureLabel ?? natureLabel(review)} 这笔批准；同登记编号 ${review.registration} 下另有一笔已通过且未撤回的复核：${sibling.natureLabel}（${sibling.transferred} B，复核编号 ${sibling.id}）。在“预算复核结果”下拉框中选择它即可签发，两笔不同复核各自产生独立报告编号。`))
    card.append(createElement('p', 'outcome-body',
      '本笔撤回已释放该笔批准的占用；如需要，可对原采集记录重新发起一次预算复核。'))
  } else {
    heading.textContent = '撤回已生效，已释放该笔下一次复核的机会'
    card.append(heading)
    card.append(createElement('p', 'outcome-body',
      `复核编号 ${review.id}（${review.registration} · ${review.natureLabel ?? natureLabel(review)}）已标记撤回；此后用它签发会被拒绝，且不会悄悄生成新报告。可在上方“采集记录”中重新选择该采集，点击“复核所选采集”取得新的复核后再签发。`))
  }

  withdrawResult.append(card)
  if (!withdrawStatus.textContent) {
    withdrawStatus.textContent = `撤回结果：${heading.textContent}`
  }
}

function loadSelections(options = {}) {
  const evidenceId = options.evidenceId ?? evidenceSelect.value
  const reviewId = options.reviewId ?? reviewSelect.value
  const state = readLedger()

  evidenceSelect.replaceChildren(...state.evidence.map(item => new Option(
    `${item.registration} · ${item.label} · ${item.transferred} B · ${natureLabel(item)}`, item.id)))
  reviewSelect.replaceChildren(...state.reviews.map(item => new Option(reviewOptionLabel(item), item.id)))

  // 同步重建选项时始终保留经办人当前选择；迟到出现的新复核不得顶替眼前选择。
  if (state.evidence.some(item => item.id === evidenceId)) evidenceSelect.value = evidenceId
  if (state.reviews.some(item => item.id === reviewId)) reviewSelect.value = reviewId

  reflectEvidence()
  renderReviews(state)
  renderReports(state)
  renderWithdrawalPanel(state)
  return state
}

captureForm.addEventListener('submit', async event => {
  event.preventDefault()
  const button = captureForm.querySelector('button')
  button.disabled = true
  setStatus('capture-status', '正在采集所选入口…')
  try {
    const input = new FormData(captureForm)
    const registration = input.get('registration').trim()
    const target = input.get('target')
    if (!registration) throw new Error('登记编号不能为空')
    const record = await captureTarget(TARGETS[target], { detail: input.has('detail'), registration, target })
    const stored = await saveEvidence(record)
    loadSelections({ evidenceId: stored.id })
    setStatus('capture-status',
      `已保存 ${stored.resources.length} 条资源请求，实测传输 ${stored.transferred} B（${natureLabel(stored)}）`)
  } catch (error) {
    setStatus('capture-status', error.message)
  } finally {
    button.disabled = false
  }
})

document.querySelector('#review-form').addEventListener('submit', async event => {
  event.preventDefault()
  const button = event.currentTarget.querySelector('button')
  button.disabled = true
  setStatus('review-status', '正在复核所选采集…')
  try {
    const reviewed = await reviewBudget(evidenceSelect.value, Number(document.querySelector('#limit').value))
    loadSelections({ evidenceId: reviewed.evidenceId, reviewId: reviewed.id })
    setStatus('review-status', reviewed.approved
      ? `预算复核通过（${reviewed.natureLabel} · ${reviewed.transferred} / ${reviewed.limit} B），可在下方签发`
      : `超过传输上限（${reviewed.transferred} / ${reviewed.limit} B）`)
  } catch (error) {
    setStatus('review-status', error.message)
  } finally {
    button.disabled = false
  }
})

let publishing = false
document.querySelector('#publish-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (publishing) return
  const reviewId = reviewSelect.value
  publishing = true
  const button = document.querySelector('#publish-form button')
  button.disabled = true
  setStatus('publish-status', '正在核对复核状态与既有签发回执…')
  try {
    const result = await publishReport(reviewId)
    loadSelections()
    const report = result.report
    if (result.reused) {
      setStatus('publish-status',
        `已签发审计报告（沿用既有回执）：报告编号 ${report.id} —— 同一笔复核在多个标签页只产生一个有效报告编号`)
    } else {
      setStatus('publish-status',
        `已签发审计报告：报告编号 ${report.id}（${report.natureLabel} · 实测 ${report.transferred} B）`)
    }
    const row = reportList.querySelector(`[data-report-id="${CSS.escape(report.id)}"]`)
    row?.classList.add('just-issued')
  } catch (error) {
    setStatus('publish-status', error.message)
  } finally {
    publishing = false
    button.disabled = false
  }
})

async function handleWithdraw(reviewId, button) {
  if (!reviewId) return
  if (button) button.disabled = true
  setStatus('withdraw-status', '正在撤回预算批准…')
  try {
    const outcome = await withdrawReview(reviewId)
    loadSelections()
    const headline = withdrawResult.querySelector('.outcome-heading')?.textContent ?? '撤回已生效'
    setStatus('withdraw-status', headline)
    if (button) {
      button.textContent = '已撤回'
      button.disabled = true
    }
  } catch (error) {
    setStatus('withdraw-status', error.message)
    if (button) button.disabled = false
  }
}

evidenceSelect.addEventListener('change', reflectEvidence)

// 其他标签页（或同一浏览器的其他文档）写入账本后，本页不刷新、不重新加载
// 入口脚本与图谱分块，就地重建列表与下拉选择，并保留当前选中的复核。
window.addEventListener('storage', event => {
  if (event.key !== KEY && event.key !== null) return
  loadSelections()
})

loadSelections()
