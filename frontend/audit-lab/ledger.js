// 产物取证与预算复核的本地账本。
//
// 跨标签一致性约定：
// 1. 所有读-改-写都经过同一个 Web Lock 临界区（同一来源的标签页共享锁），
//    避免两个标签页并发签发时“整份状态覆盖写”丢失对方结果。
// 2. 同一笔预算复核（reviewId）最多只有一个有效报告编号：签发是幂等的，
//    重复签发（另一个标签页、刷新后再次提交）一律回传已存在的回执。
// 3. 预算批准可以撤回；撤回只影响“此后能否用这笔复核签发新报告”，
//    已经生效的报告不作废、不删除。
// 4. 状态变更后由 main.js 监听 window 的 storage 事件就地刷新页面，
//    不刷新页面、不重新加载入口脚本或图谱分块。

export const KEY = 'bundle-audit-desk:browser-evidence-v1'
const LOCK_NAME = 'bundle-audit-desk:audit-lab-ledger'

export class LedgerError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'LedgerError'
    this.code = code
  }
}

function normalize(state) {
  const source = state && typeof state === 'object' ? state : {}
  return {
    evidence: Array.isArray(source.evidence) ? source.evidence : [],
    reviews: Array.isArray(source.reviews) ? source.reviews : [],
    reports: Array.isArray(source.reports) ? source.reports : [],
  }
}

export function readLedger() {
  try {
    const stored = localStorage.getItem(KEY)
    return normalize(stored ? JSON.parse(stored) : null)
  } catch {
    return { evidence: [], reviews: [], reports: [] }
  }
}

function writeLedger(state) {
  // 整份状态一次性落盘；调用方持有跨标签锁，读-改-写不会被其他标签页穿插。
  localStorage.setItem(KEY, JSON.stringify(normalize(state)))
}

// 在跨标签互斥临界区内执行 state 的读-改-写。mutator 直接修改 state 并返回
// 业务结果；抛错则不落盘。Web Locks 不可用时退化为当前线程内的同步临界区
// （本模块的动作本身都是同步读改写，退化路径同样不会在单个动作内被打断）。
async function withLedgerLock(mutator) {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (locks && typeof locks.request === 'function') {
    return locks.request(LOCK_NAME, async () => {
      const state = readLedger()
      const value = mutator(state)
      writeLedger(state)
      return value
    })
  }
  const state = readLedger()
  const value = mutator(state)
  writeLedger(state)
  return value
}

function shortId(id) {
  return typeof id === 'string' && id.length > 8 ? `${id.slice(0, 8)}…` : id ?? ''
}

// 根据实测传输量判断这次采集的性质：
// transferred > 0 表示确实发生了资源传输（实传图谱/实传采集）；
// 为 0 表示所有请求都命中缓存、没有新的字节传输（0 B 回访）。
export function evidenceNature(evidence) {
  const transferred = Number(evidence?.transferred)
  if (Number.isFinite(transferred) && transferred > 0) {
    return evidence?.target === 'graph' ? 'live-graph' : 'transferred'
  }
  return 'zero-revisit'
}

export const NATURE_LABELS = {
  'live-graph': '实传图谱',
  transferred: '实传采集',
  'zero-revisit': '0 B 回访',
  unknown: '采集记录',
}

export function natureLabel(record) {
  if (!record) return NATURE_LABELS.unknown
  const kind = record.nature ?? evidenceNature(record)
  return NATURE_LABELS[kind] ?? NATURE_LABELS.unknown
}

export function isReviewWithdrawn(review) {
  return Boolean(review && (review.withdrawn === true || review.status === 'withdrawn'))
}

export function formatLedgerTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return date.toLocaleString('zh-CN', { hour12: false })
}

export async function saveEvidence(record) {
  const row = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    ...record,
    nature: evidenceNature(record),
  }
  return withLedgerLock(state => {
    state.evidence.push(row)
    return row
  })
}

export async function reviewBudget(evidenceId, limit) {
  return withLedgerLock(state => {
    const evidence = state.evidence.find(item => item.id === evidenceId)
    if (!evidence) throw new LedgerError('请先选择一条浏览器采集记录', 'EVIDENCE_NOT_FOUND')
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new LedgerError('请输入非负整数字节上限', 'BAD_LIMIT')
    }
    const nature = evidence.nature ?? evidenceNature(evidence)
    const review = {
      id: crypto.randomUUID(),
      evidenceId,
      registration: evidence.registration,
      target: evidence.target,
      targetLabel: evidence.label ?? evidence.target,
      nature,
      natureLabel: NATURE_LABELS[nature] ?? NATURE_LABELS.unknown,
      limit,
      transferred: evidence.transferred,
      approved: evidence.transferred <= limit,
      withdrawn: false,
      createdAt: new Date().toISOString(),
    }
    state.reviews.push(review)
    return review
  })
}

// 签发审计报告。返回 { report, reused }：
// reused=true 表示这笔复核此前已有有效回执，本次只是把同一个报告编号回传。
export async function publishReport(reviewId) {
  return withLedgerLock(state => {
    const review = state.reviews.find(item => item.id === reviewId)
    if (!review) {
      throw new LedgerError('请选择一笔有效的预算复核', 'REVIEW_NOT_FOUND')
    }

    // 幂等回执：同一 reviewId 永远只对应最早签发的那一份有效报告。
    const existing = state.reports.find(item => item.reviewId === reviewId)
    if (existing) {
      return { report: existing, reused: true }
    }

    if (!review.approved) {
      throw new LedgerError('只能使用已通过的预算复核签发', 'REVIEW_NOT_APPROVED')
    }
    if (isReviewWithdrawn(review)) {
      throw new LedgerError('该笔预算批准已撤回，不能再悄悄签出新的审计报告', 'REVIEW_WITHDRAWN')
    }

    const evidence = state.evidence.find(item => item.id === review.evidenceId)
    const nature = review.nature ?? (evidence ? evidenceNature(evidence) : 'unknown')
    const report = {
      id: crypto.randomUUID(),
      reviewId,
      evidenceId: review.evidenceId,
      registration: review.registration,
      target: review.target,
      targetLabel: review.targetLabel ?? evidence?.label ?? review.target,
      nature,
      natureLabel: review.natureLabel ?? NATURE_LABELS[nature] ?? NATURE_LABELS.unknown,
      transferred: review.transferred,
      limit: review.limit ?? null,
      buildEntry: evidence?.buildEntry ?? review.buildEntry ?? null,
      issuedAt: new Date().toISOString(),
      status: 'valid',
    }
    state.reports.push(report)
    return { report, reused: false }
  })
}

// 计算一笔撤回复核在当前账本中的结果分类，供撤回结果面板与跨标签同步渲染。
// outcome.kind:
//   completed       —— 该复核已经签发过报告，报告生效且不作废；
//   sibling-active —— 同一登记编号还有另一笔已通过且未撤回的复核；
//   released        —— 没有在办签发、也没有同编号替代批准，撤回释放重新复核机会。
export function summarizeWithdrawal(state, review) {
  const receipt = state.reports.find(item => item.reviewId === review.id) ?? null
  if (receipt) {
    return { kind: 'completed', receipt, sibling: null }
  }
  const sibling = state.reviews
    .filter(item => (
      item.id !== review.id
      && item.registration === review.registration
      && item.approved
      && !isReviewWithdrawn(item)
    ))
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
    .map(item => ({
      id: item.id,
      shortId: shortId(item.id),
      registration: item.registration,
      target: item.target,
      targetLabel: item.targetLabel ?? item.target,
      nature: item.nature ?? evidenceNature(item),
      natureLabel: item.natureLabel ?? natureLabel(item),
      transferred: item.transferred,
      createdAt: item.createdAt,
    }))[0] ?? null
  if (sibling) return { kind: 'sibling-active', receipt: null, sibling }
  return { kind: 'released', receipt: null, sibling: null }
}

// 撤回一笔已通过的预算批准。重复撤回是幂等的，返回当前结果分类。
export async function withdrawReview(reviewId, reason = '经办人撤回预算批准') {
  return withLedgerLock(state => {
    const review = state.reviews.find(item => item.id === reviewId)
    if (!review) {
      throw new LedgerError('找不到这笔预算复核', 'REVIEW_NOT_FOUND')
    }
    if (!review.approved) {
      throw new LedgerError('只有已通过的预算复核可以撤回批准', 'REVIEW_NOT_APPROVED')
    }
    const alreadyWithdrawn = isReviewWithdrawn(review)
    if (!alreadyWithdrawn) {
      review.withdrawn = true
      review.status = 'withdrawn'
      review.withdrawnAt = new Date().toISOString()
      review.withdrawReason = reason
    }
    const outcome = summarizeWithdrawal(state, review)
    return { review, ...outcome, alreadyWithdrawn }
  })
}

// 供页面在 storage 同步 / 初次加载时渲染最近一次撤回结果。
export function latestWithdrawalOutcome(state = readLedger()) {
  const withdrawn = state.reviews
    .filter(isReviewWithdrawn)
    .sort((a, b) => String(b.withdrawnAt ?? '').localeCompare(String(a.withdrawnAt ?? '')))[0]
  if (!withdrawn) return null
  return { review: withdrawn, ...summarizeWithdrawal(state, withdrawn) }
}

// 测试 / 自动化可以通过 window.__auditLab 直接驱动账本；页面自身只走 UI 事件。
if (typeof window !== 'undefined') {
  window.__auditLab = {
    KEY,
    readLedger,
    saveEvidence,
    reviewBudget,
    publishReport,
    withdrawReview,
    summarizeWithdrawal,
    latestWithdrawalOutcome,
    natureLabel,
    isReviewWithdrawn,
  }
}
