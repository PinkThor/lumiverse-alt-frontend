/**
 * The harness turn timeline.
 *
 * This is deliberately not a chat message. A harness turn is a durable,
 * stepped operation with its own status, approvals and commit receipt; the
 * intermediate steps must not be interleaved into the transcript. The panel
 * renders the active turn (and a compact list of recent turns) above the
 * composer, separate from `MessageList`.
 */

import { useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import {
  approve,
  getTurn,
  harnessStore,
  refreshTurns,
  reject,
  replayTurn,
  retryBlocked,
  selectTurn,
  stopTurn,
  type HarnessTurnState,
} from '../harness/store'
import { deriveTimeline, stepKindLabel, type StepStatus } from '../harness/timeline'
import {
  HARNESS_WORKFLOWS,
  harnessWorkflowLabel,
  isActiveState,
  isOpenKodoError,
  type TurnState,
} from '../harness/protocol'
import { setHarnessWorkflowPersisted } from '../harness/bootstrap'

function statusClass(state: TurnState | 'unknown'): string {
  switch (state) {
    case 'completed':
      return 'is-ok'
    case 'failed':
    case 'cancelled':
      return 'is-danger'
    case 'blocked':
      return 'is-warn'
    case 'awaiting_approval':
      return 'is-warn'
    case 'running':
      return 'is-active'
    default:
      return 'is-muted'
  }
}

function stepStatusLabel(status: StepStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending'
    case 'running':
      return 'Running'
    case 'awaiting_approval':
      return 'Awaiting approval'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    case 'blocked':
      return 'Blocked'
    case 'retrying':
      return 'Retrying'
    case 'skipped':
      return 'Skipped'
    case 'cancelled':
      return 'Cancelled'
    default:
      return status
  }
}

function turnStateLabel(state: TurnState | 'unknown'): string {
  switch (state) {
    case 'queued':
      return 'Queued'
    case 'running':
      return 'Running'
    case 'awaiting_approval':
      return 'Awaiting approval'
    case 'blocked':
      return 'Blocked'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
    default:
      return 'No turn'
  }
}

function ApprovalPrompt({ turn }: { turn: HarnessTurnState }) {
  const [note, setNote] = useState('')
  const view = turn.view
  const approvalId = view?.approvalId ?? view?.approval?.id ?? null
  if (!view || view.state !== 'awaiting_approval' || !approvalId) return null
  const approval = view.approval
  const timeline = deriveTimeline(view, turn.events)
  const pendingStep =
    timeline.steps.find((step) => step.status === 'awaiting_approval') ??
    timeline.steps[timeline.steps.length - 1]
  const busy = turn.pendingAction === 'approve' || turn.pendingAction === 'reject'
  return (
    <div class="harness-approval" role="group" aria-label="Harness approval required">
      <div class="harness-approval-head">
        <span class="harness-approval-title">{approval?.title || 'Approval required'}</span>
        <span class="harness-approval-step">
          {pendingStep ? pendingStep.label : 'Next step'}
          {view.step ? ` · step ${view.step.index + 1} of ${view.step.total}` : ''}
        </span>
      </div>
      {approval?.detail && <p class="harness-approval-detail">{approval.detail}</p>}
      <p class="harness-approval-copy">
        The harness is paused before this step. Approve to continue, or reject to stop the turn. The
        draft stays in the composer until the turn is accepted or blocked.
      </p>
      <div class="harness-approval-row">
        <input
          class="harness-approval-note"
          type="text"
          value={note}
          placeholder="Optional note for the decision"
          aria-label="Optional note for the approval decision"
          disabled={busy}
          onInput={(event) => setNote((event.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="btn small primary"
          disabled={busy}
          onClick={() => {
            const trimmed = note.trim()
            setNote('')
            void approve(turn.turnId, approvalId, trimmed || null)
          }}
        >
          {turn.pendingAction === 'approve' ? 'Approving…' : 'Approve'}
        </button>
        <button
          type="button"
          class="btn small danger"
          disabled={busy}
          onClick={() => {
            const trimmed = note.trim()
            setNote('')
            void reject(turn.turnId, approvalId, trimmed || null)
          }}
        >
          {turn.pendingAction === 'reject' ? 'Rejecting…' : 'Reject'}
        </button>
      </div>
      <div class="harness-approval-id">Approval id: {approvalId}</div>
    </div>
  )
}

function TurnTimeline({ turn }: { turn: HarnessTurnState }) {
  const timeline = deriveTimeline(turn.view, turn.events)
  const state = timeline.status
  const active = isActiveState(state === 'unknown' ? null : state)
  const blocked = state === 'blocked'
  const failed = state === 'failed'
  const busy = turn.pendingAction !== null
  return (
    <div class="harness-turn">
      <div class="harness-turn-head">
        <span class={`harness-status ${statusClass(state)}`} role="status">
          {turnStateLabel(state)}
        </span>
        {timeline.currentStep && (
          <span class="harness-current-step">
            Step {timeline.currentStep.index + 1} of {timeline.currentStep.total}:{' '}
            {stepKindLabel(timeline.currentStep.kind) ?? timeline.currentStep.kind}
          </span>
        )}
        <span class="harness-turn-id">{turn.turnId}</span>
        <span class="harness-turn-actions">
          <button
            type="button"
            class="btn small"
            disabled={busy}
            onClick={() => {
              void getTurn(turn.turnId)
              void replayTurn(turn.turnId)
            }}
            title="Refresh the turn state and replay events from the last cursor"
          >
            Refresh
          </button>
          {active && (
            <button
              type="button"
              class="btn small danger"
              disabled={busy}
              onClick={() => void stopTurn(turn.turnId)}
              title="Stop this harness turn at a safe boundary"
            >
              {turn.pendingAction === 'stop' ? 'Stopping…' : 'Stop turn'}
            </button>
          )}
          {blocked && (
            <button
              type="button"
              class="btn small primary"
              disabled={busy}
              onClick={() => void retryBlocked(turn.turnId)}
              title="Clear the block and retry the same step"
            >
              {turn.pendingAction === 'retry' ? 'Retrying…' : 'Retry blocked step'}
            </button>
          )}
        </span>
      </div>

      {turn.error && (
        <div class="harness-banner is-danger" role="alert">
          {turn.error}
        </div>
      )}
      {blocked && timeline.blockedReason && (
        <div class="harness-banner is-warn" role="alert">
          <strong>Blocked:</strong> {timeline.blockedReason}
        </div>
      )}
      {failed && timeline.errorMessage && (
        <div class="harness-banner is-danger" role="alert">
          <strong>Failed:</strong> {timeline.errorMessage}
        </div>
      )}

      <ApprovalPrompt turn={turn} />

      {timeline.steps.length > 0 && (
        <section class="harness-section" aria-label="Harness steps">
          <h4 class="harness-section-title">Steps</h4>
          <ol class="harness-steps">
            {timeline.steps.map((step) => (
              <li class={`harness-step is-${step.status}`} key={step.stepId}>
                <span class={`harness-step-dot is-${step.status}`} aria-hidden="true" />
                <span class="harness-step-body">
                  <span class="harness-step-line">
                    <span class="harness-step-label">{step.label}</span>
                    <span class="harness-step-status">{stepStatusLabel(step.status)}</span>
                    {step.attempt !== null && step.attempt > 1 && (
                      <span class="harness-step-attempt">attempt {step.attempt}</span>
                    )}
                  </span>
                  {step.detail && <span class="harness-step-detail">{step.detail}</span>}
                  <span class="harness-step-id">{step.stepId}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section class="harness-section" aria-label="Harness artifacts and tools">
        <h4 class="harness-section-title">Artifacts</h4>
        {timeline.artifacts.length === 0 ? (
          <div class="harness-empty">No artifacts reported yet.</div>
        ) : (
          <ul class="harness-list">
            {timeline.artifacts.map((artifact) => (
              <li key={`${artifact.artifactId}:${artifact.sequence}`}>
                <span class="harness-mono">{artifact.artifactId}</span>
                {artifact.integrity && <span class="harness-tag">{artifact.integrity}</span>}
              </li>
            ))}
          </ul>
        )}
        <h4 class="harness-section-title">Tool calls</h4>
        {timeline.toolCalls.length === 0 ? (
          <div class="harness-empty">No tool calls reported by the backend.</div>
        ) : (
          <ul class="harness-list">
            {timeline.toolCalls.map((call) => (
              <li key={call.key}>
                <span class="harness-mono">{call.toolName}</span>
                <span class={`harness-tag is-${call.status}`}>{call.status}</span>
                {call.detail && <span class="harness-step-detail">{call.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section class="harness-section" aria-label="Harness commit">
        <h4 class="harness-section-title">Commit</h4>
        <div class={`harness-commit is-${timeline.commit.status}`}>
          {timeline.commit.status === 'finished' && (
            <>
              <span class="harness-tag is-ok">Committed</span>
              {timeline.commit.hostRef && (
                <span class="harness-mono">message {timeline.commit.hostRef}</span>
              )}
            </>
          )}
          {timeline.commit.status === 'failed' && (
            <>
              <span class="harness-tag is-danger">Commit failed</span>
              {timeline.commit.detail && <span>{timeline.commit.detail}</span>}
            </>
          )}
          {timeline.commit.status === 'none' && (
            <span class="harness-empty">
              {timeline.commit.detail ?? 'Not committed yet.'}
            </span>
          )}
        </div>
      </section>

      <section class="harness-section" aria-label="Harness brief">
        <h4 class="harness-section-title">Harness brief</h4>
        {timeline.brief ? (
          <details class="harness-brief" open>
            <summary>What the final writer was instructed to do</summary>
            <pre>{timeline.brief}</pre>
          </details>
        ) : (
          <div class="harness-empty">No harness brief reported yet.</div>
        )}
      </section>

      {timeline.deliverable && timeline.commit.status !== 'finished' && (
        <details class="harness-deliverable">
          <summary>Harness deliverable (preview; not yet in chat)</summary>
          <pre>{timeline.deliverable}</pre>
        </details>
      )}
    </div>
  )
}

export function HarnessTurnPanel() {
  const enabled = useStore(harnessStore, (state) => state.enabled)
  const extensionAvailable = useStore(harnessStore, (state) => state.extensionAvailable)
  const extensionName = useStore(harnessStore, (state) => state.extensionName)
  const activeTurnId = useStore(harnessStore, (state) => state.activeTurnId)
  const turns = useStore(harnessStore, (state) => state.turns)
  const recentTurns = useStore(harnessStore, (state) => state.recentTurns)
  const error = useStore(harnessStore, (state) => state.error)
  const draftStatus = useStore(harnessStore, (state) => state.draftStatus)
  const draftChatId = useStore(harnessStore, (state) => state.draftChatId)
  const connection = useStore(harnessStore, (state) => state.connection)
  const lastListError = useStore(harnessStore, (state) => state.lastListError)
  const chatId = useStore(harnessStore, (state) => state.chatId)
  const workflowId = useStore(harnessStore, (state) => state.workflowId)
  const [collapsed, setCollapsed] = useState(false)

  if (!enabled) return null
  const activeTurn = activeTurnId ? turns[activeTurnId] ?? null : null

  return (
    <section class="harness-panel" data-component="HarnessTurnPanel" aria-label="Harness turn timeline">
      <div class="harness-panel-head">
        <div class="harness-panel-title-wrap">
          <span class="harness-panel-title">Harness turn</span>
          {extensionAvailable ? (
            <span class="harness-panel-sub">{extensionName ?? 'Lumiverse Harness'}</span>
          ) : (
            <span class="harness-panel-sub is-warn">Extension unavailable</span>
          )}
          {connection !== 'open' && <span class="harness-panel-sub is-warn">Reconnecting…</span>}
          <span class="harness-panel-sub">Workflow: {harnessWorkflowLabel(workflowId)}</span>
        </div>
        <div class="harness-panel-head-actions">
          {chatId && extensionAvailable && (
            <button
              type="button"
              class="btn small"
              onClick={() => void refreshTurns(chatId)}
              title="Reload the recent harness turns for this chat"
            >
              Reload turns
            </button>
          )}
          <button
            type="button"
            class="btn small"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? 'Show' : 'Hide'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div class="harness-workflow-row">
            <span class="harness-workflow-label">Workflow</span>
            <div class="segmented small harness-workflow" role="group" aria-label="Harness workflow">
              {HARNESS_WORKFLOWS.map((workflow) => (
                <button
                  type="button"
                  key={workflow.id}
                  class={workflowId === workflow.id ? 'active' : ''}
                  aria-pressed={workflowId === workflow.id}
                  title={workflow.description}
                  onClick={() => void setHarnessWorkflowPersisted(workflow.id)}
                >
                  {workflow.label}
                </button>
              ))}
            </div>
            <span class="harness-workflow-current">Selected: {harnessWorkflowLabel(workflowId)}</span>
          </div>
          {!extensionAvailable && (
            <div class="harness-banner is-warn" role="alert">
              The Lumiverse Harness extension is not available. Harness mode will keep your draft and show
              the error instead of falling back. Switch to Normal mode in the composer to send without the
              harness.
            </div>
          )}
          {error && (
            <div class="harness-banner is-danger" role="alert">
              <strong>{isOpenKodoError(error) ? 'OpenKodo unavailable' : 'Harness error'}:</strong> {error}
              {(draftStatus === 'blocked' || draftStatus === 'error') && (
                <span class="harness-banner-note"> Your draft is preserved.</span>
              )}
            </div>
          )}
          {draftStatus === 'submitting' && draftChatId === chatId && (
            <div class="harness-banner is-info" role="status">
              Starting the harness turn. Your draft stays in the composer until the backend accepts it.
            </div>
          )}
          {lastListError && (
            <div class="harness-banner is-warn" role="status">
              Could not list recent turns: {lastListError}
            </div>
          )}

          {activeTurn ? (
            <TurnTimeline turn={activeTurn} />
          ) : (
            <div class="harness-empty">
              {extensionAvailable
                ? 'Harness mode is on. Send a message to start a turn; the timeline will appear here.'
                : 'Harness mode is on, but the extension is not available.'}
            </div>
          )}

          {recentTurns.length > 0 && (
            <section class="harness-section" aria-label="Recent harness turns">
              <h4 class="harness-section-title">Recent turns</h4>
              <div class="harness-recent">
                {recentTurns.map((summary) => (
                  <button
                    type="button"
                    key={summary.turnId}
                    class={`harness-recent-item${summary.turnId === activeTurnId ? ' is-active' : ''}`}
                    onClick={() => selectTurn(summary.turnId)}
                    title={summary.request || summary.turnId}
                  >
                    <span class={`harness-status ${statusClass(summary.state)}`}>
                      {turnStateLabel(summary.state)}
                    </span>
                    <span class="harness-recent-request">
                      {summary.request || '(no request text)'}
                    </span>
                    {summary.committed && <span class="harness-tag is-ok">committed</span>}
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </section>
  )
}
