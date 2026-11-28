# Run dispatch and response timing

A run starts in the process that makes it due. When the API commits a message, a new
bot's greeting, or an answer, `RunJobPublisher` records the run's wake time and
`RunStarter` begins executing it in that same API process as an independent task;
the HTTP request returns at once and clients follow the reply through realtime.
Routines, bot-to-bot messages, webhooks and retries start the same way in whichever
process creates them. No queue, scan, shared slot or notification sits between a
due run and its start, so one slow or stuck run never delays another. A run due
later starts from a timer in the process that scheduled it.

Code that makes a run due calls `wakeRun` after its commit. A nudge that fails is
logged and never fails the work that recorded the run; recovery starts the run from
its row.

Each start claims the run through the executor's atomic lease and fence checks, so
however many API and worker processes run, a run executes once. Model streams and
tools run independently after durable ownership and heartbeats are established.

A process that is shutting down or lacks memory headroom hands the run over: it
publishes the run id on the realtime connection and a worker takes it. Shutdown
requeues in-flight runs the same way, so the replacement process resumes them
within moments of a deploy. With `RUN_DRAIN_ENABLED`, a stopping worker first lets
each run it is executing end its turn, for up to `RUN_DRAIN_MS`, because a turn cut
off mid-step repeats its model call or tool call; it keeps renewing those leases and
claims nothing new meanwhile. A turn that finishes a step while its process is
stopping does not start another: it saves the turn, with the reply built so far, and
hands the run back, and the next process resumes with the next model call; if that
fails, the turn goes on where it is. A turn whose step was its last simply ends. A stopping API requeues its runs at once on SIGTERM. `deploy-main.sh`
instead sends a replaced API the signal its image's `org.ella.run-drain-signal`
label names: it closes its listener, so the proxy sends requests and live streams to
the new API, and drains its runs the same way. A SIGTERM during that drain hands them
back at once.

Recovery is never on the path a new run takes. Each worker scans for runnable rows
at startup and every five seconds and starts any it finds: a run whose process died,
an expired execution lease, or a lost start or handover.

A bot uses its computer for one run at a time. A message sent while a run is going
steers that run instead of waiting. Background runs that need the computer while
another run of the same bot holds it stay queued; the run that releases the computer
starts the next one waiting, and recovery leaves them untouched until then.
Execution timing starts after computer ownership is acquired.

A scheduled task that runs in its chat and a message from another bot never start
beside another run in that chat. Each waits for the run under way there to end,
then starts in the order it arrived and reads what that run did, so two turns never
take on the same request at once. The run that ends starts the next one, and a
five-minute recheck backs that up. A scheduled task still waiting after five
minutes hands its task to the working run instead. A message from another bot keeps
waiting for a turn of its own, because its reply goes back to that bot.

Graphile remains responsible for scheduled and maintenance jobs. Those jobs can
create runs, which use the same direct dispatch path. Legacy run deliveries remain
supported during rolling upgrades and drain safely against the same database
claims. Pending legacy retry times are carried into the new run schedule by the
additive migration. A compatibility trigger also stamps retry backoff when an
older worker requeues after the migration; explicit new-worker schedules take
precedence. Remove that trigger only after those older releases have drained.
Embedded installations using the memory job driver retain their
existing dispatch and recovery behavior.

## Timing

Structured logs emit `run.execution_started`, `run.first_response`, and
`run.finished`. Timing fields contain durations in milliseconds:

| Field                   | Meaning                                                                      |
| ----------------------- | ---------------------------------------------------------------------------- |
| `run.pre_run_wait_ms`   | Source message to run creation, including steering held behind earlier work. |
| `run.queue_wait_ms`     | Run creation to its first execution start.                                   |
| `run.first_response_ms` | Source message to first persisted visible reply text or reply card.          |
| `run.total_ms`          | Source message to run completion or failure.                                 |
| `run.execution_wall_ms` | First execution start to completion, including retries and human waits.      |

These are run-level measurements. Multiple steering messages can share one run;
its selected source message defines the timing origin. When a run has no source
message, its creation time is the origin. Missing start,
response, or completion timestamps omit the corresponding duration rather than
reporting zero. Use `run.trigger` and `run.outcome` to distinguish interactive,
scheduled, successful, and failed work. Use each run's first-response record for
response latency distributions and its terminal record for total duration; do not
mix timing fields repeated on different lifecycle events as independent samples.

The first response timestamp is persisted in the same transaction as its output
and is preserved across attempts, restarts, and resumes. Streamed text, final-only
replies, message tools, and reply cards count. Reasoning, working placeholders,
activity-only progress, and hidden metadata do not. Timing adds no message content
or new personal identifiers to logs. A timing-log read failure cannot fail an
already committed operation.

These are server-side availability measurements. They do not measure network
delivery or rendering on a user's device. Client delivery/render timing would need
a separate acknowledgement.

Recurring timer routines mark their origin durably and keep one pristine pending
catch-up run for the same routine, prompt, thread, and model selection. A later
tick reuses that pending work and advances the next scheduled tick, preserving
any computer retry delay. Already started runs, manual tests, explicit retries,
one-shot schedules, and change/event-triggered runs remain separate. Unmarked
older firings are preserved: a scheduled firing event alone cannot distinguish
recurring work from a one-shot whose routine was later edited.
A bounded pass cancels redundant marked timer rows with no attempts, effects,
output, steering, checkpoint, or live computer ownership, preserving historical
rows and terminal events. The `routine.coalesced` log records reuse without
another `routine.fired` event.
A timer run whose first start is at least 15 minutes after the most recent occurrence
due by then (counted from the occurrence in its marker) tells the agent both
times in the routine's timezone, so a catch-up after downtime can adapt instead
of assuming it is still the scheduled time. Late runs are never skipped. The due time is
recorded on the run at that first start, so a resume reuses it and a later schedule edit
does not change it, and the routine's run history shows it ("Started 40m late").
Already-started runs with no recorded lateness remain unlabelled on resume.
Committed timer runs and their advanced schedules remain intact when publication
fails. Recovery repairs delivery for every driver; a notification failure never
rolls back work that another tick or dispatcher can already own.

Interactive work is scanned before scheduled/reaction work in each bounded pass.
When memory admission declines a run, dispatch leaves it durable and continues
scanning instead of waiting in a dispatch slot. Memory admission independently
checks available physical memory and unused JavaScript heap space against the
same small attachment startup buffer. External buffers are not counted against
the JavaScript heap limit, and live-run counts do not set a concurrency limit.
Notifications and periodic recovery reopen completed lanes without restarting
active pagination. Active model streams have no new duration limit.

`run.admission_wait` and `run.admission_resumed` identify a capacity episode and
its duration without logging every retry. Independently, every thirty seconds the
worker reports `run.queue_delayed` as an error when an interactive run has been due
and unstarted for at least thirty seconds, measured from the later of creation and
wake time. Runs waiting for their own bot's earlier run on its computer, retry
backoff, future retries and scheduled work do not count. The error carries
`queue.delayed_runs`, `queue.oldest_wait_ms`, `queue.oldest_run_id`, and the
reporting process's health: `worker.active_runs`, `db.pool.total`, `db.pool.idle`,
`db.pool.waiting`, `event_loop.delay_max_ms` and `event_loop.delay_p99_ms`.
`run.queue_recovered` marks recovery. These checks do not block dispatch.

For optional Axiom monitoring, alert when the following query returns any events
in the last two minutes (use the deployment's configured dataset):

```apl
['YOUR_DATASET']
| where message == "run.queue_delayed"
| summarize delayed = count()
| where delayed > 0
```

The application emits the signal; notification routing belongs in the deployment's
monitor configuration. No hosted monitoring service is required for dispatch.

## Run detail reads

`runs.get`, `runs.events`, and `runs.children` require an authenticated Space member.
The server checks the Run, Bot, and Thread against the actor's Space in the same scoped
query. Historical detail remains readable after its Bot is archived. A missing or
cross-Space Run is answered as not found, without reading its events or children.

`runs.get` returns the persisted status alongside a projected product state, explicit
phase, retry time, safe failure metadata, and direct children. The projection never
replaces the persisted Run state machine. `runs.events` returns versioned safe payloads
only; its cursor is the stored Thread `Event.seq`, includes sequence 0 on the first page,
and advances across malformed rows so one corrupt payload cannot block later rows. `runs.children` uses the persisted
`delegatedFromRunId` relation and a stable `(createdAt, id)` cursor. Parent ids inside
event JSON are never authorization evidence.

New lifecycle events use payload version 1 and a type-specific strict allowlist. The
write path validates version, payload, actor, and trace before allocating an event
sequence. Missing versions remain readable as legacy version 0 through known-field
projection. The executor writes the initial `planning` phase; other controls acquire
their versioned writers with their own consistency changes.

Clients keep their event cursor and re-read after the existing Thread realtime signal
or reconnect. There is no Run subscription endpoint, timed data reread, or materialized
Run view. Recovery continues to use persisted Run, Attempt, checkpoint, and
ExternalEffect records rather than transient progress.

The metadata migration only adds nullable Event columns. It is compatible with the
previous release; rollback can leave those columns unused while old writers continue
writing null metadata. Invalid version-1 writes fail before storage. Malformed stored
rows are reported and skipped without exposing their JSON. The PostgreSQL integration
harness verifies the migration, encrypted-payload reads, same-Space and cross-Space HTTP
authorization, sequence-zero cursor progress, and stable child pagination.

## Run controls

`runs.cancel`, `runs.retry`, `runs.pause`, and `runs.resume` require an authenticated
member of the Run's Space. The server loads the Run with its Bot and Thread in that
Space; a missing or cross-Space Run is a 404. Historical reads remain available for an
archived Bot, but retry, pause, and resume require an active Bot and a Space that accepts
work. Client-supplied Bot, Thread, parent, actor, lease, and fence values are never
authorization evidence.

Every control requires an `idempotencyKey`. `RunControlRequest` stores a hash of the
Run and action-specific request, plus a strict result containing only stable status and
Run references. Reusing a key with the same request returns the committed result;
reusing it with a different request returns conflict. The unique key is scoped by
Space, actor, and action. State changes, lifecycle events, and the control record commit
in one transaction. Prompts, tool output, provider errors, and credentials are not
stored in the control result.

### Cancellation

Single-Run cancellation selects the Run and its active direct child Runs. It uses the
same `cancelRunsInTransaction` transition as Thread Stop: Run/Task/Attempt state,
transient-progress purge, and version-1 `run.cancelled` events commit atomically. Each
child event uses that child's own Thread and Bot. Computer leases and Computer rows are
snapshotted in the transaction before cancellation becomes visible.

Only the request that commits cancellation receives cleanup data. The same transaction
stores a strict durable cleanup snapshot containing only stable references. Thread Stop
writes one such control request per cancelled Run, so each Run's teardown remains
independently recoverable. After commit, terminal Thread notifications and the content-free
Space Run signal are sent before any cleanup work, so provider failure cannot suppress the
terminal state. Cleanup then settles helper cards and starts every Computer teardown target.
It waits for all sibling teardown operations to settle; if any provider teardown or required
screen release fails, the snapshot remains pending. The lease is not explicitly released, and
both Team and dedicated-screen acquisition refuse to reclaim it while cleanup is pending, even
after its normal expiry. Only after every required teardown and lease expiry succeeds is
`cleanupCompletedAt` written.

If the API process dies after commit, the API and worker reconcilers replay pending
snapshots. Notification, Space publish, and helper-card failures do not skip required
Computer teardown. A failed screen release leaves cleanup pending just like failed provider
teardown, and a lease-expiry failure does not mark cleanup complete. External cleanup remains
at-least-once and must therefore be idempotent.
Malformed snapshots are reported and left pending rather than guessed. A duplicate or
replayed request returns the stored result without repeating those effects. A stale
worker cannot save a checkpoint or append lifecycle output after cancellation because
the existing owner/fence checks still apply.

Rollback does not reverse an already committed cancellation or replay provider side
effects. Before rolling back API code, stop new control requests and let old and new
workers drain; keep the additive control-request table and event metadata so committed
results remain readable.

### Manual retry

Retry creates a fresh Task and queued Run from the original Task prompt. It preserves
Space, user, Bot, Thread, trigger, source message, and pinned model selection. It does
not copy `clientNonce`, because the source Run's nonce cannot uniquely identify a second
Run. `Run.retryOfRunId` links the new Run and is globally unique: a source Run can have
at most one direct manual retry, and a Run that is itself a retry cannot be retried
again. A different idempotency key does not bypass that restriction.

Only a failed Run in an active Space with an active Bot is eligible. A timeout Run with
an incomplete cleanup request is also ineligible: manual retry must not start beside
provider teardown that still owns the Computer. The latest strict version-1
`run.failed` event must explicitly allow retry when present. Every `ExternalEffect`
belonging to the source Run blocks manual retry, regardless of status, including
`completed` and `media_failed`. Completed effects still belong to the original Run, and
effect idempotency keys include the original Run id, so a fresh retry cannot prove that
repeating them is safe. Legacy failed Runs without a v1 failure event remain eligible
only when they have no external effects at all.

The new Run, `run.retry.scheduled`, and control result commit together. The committing
request then calls `wakeRun` and publishes the Space signal; Graphile remains the
durable backup. `wakeRun` logs a failed nudge without failing committed work, and the
queued row remains recoverable. If the post-commit Space publish rejects, the HTTP call
can fail even though retry committed. Replaying the same key returns the stored result
without invoking the callback again; the client should reread on error or reconnect,
and recovery will still start the queued Run. Operators must not interpret that HTTP
failure as proof that no retry Run exists.

### Failure metadata

Production failure finalization first derives a safe user message, then stores a strict
version-1 failure payload only when the existing classifier recognizes its kind. The
stable code is `provider_<kind>`; rate, model, and output failures are retryable, while
key, credit, spending, auth, access, and context failures are not. The summary is capped
at 2,000 characters. Raw provider diagnostics, status metadata, stacks, and server paths
do not enter the event. Unclassified failures retain the legacy event shape.

A failure payload with `kind: "timeout"` projects as `timed_out` while the persisted
Run remains `failed`. Production execution enforces `RUN_LIFETIME_TIMEOUT_MS` from the
immutable `Run.createdAt`; pause, resume, retry and takeover do not reset it. The default
is six hours. Values below one minute, above thirty days, or invalid values fall
back to the default. API, worker and reconcilers read the same setting. The active
attempt holds a chunked abort timer, so accepted long lifetimes never exceed Node's
single-timer maximum, while reconciliation expires overdue queued, confirmed paused,
takeover, and expired-lease rows through a fenced transaction using the same
terminal-event and cleanup paths. Lease expiry itself remains recovery, not a product
timeout.

A timeout first commits the failed Run, strict failure event, and a pending timeout cleanup
request. It does not create a steering continuation in that transaction or release
Computer execution leases. This applies to durable deadline reconciliation, an active
model-turn deadline, and a deadline reached during setup or runtime assembly. The worker
retains the Computer until the durable cleanup settles; a missing settlement callback fails
closed before any continuation can be woken. After every provider teardown and lease expiry
succeeds, the completion transaction locks Thread, Bot, and the control request, creates at
most one continuation for pending steering, and records both `cleanupCompletedAt` and
`result.continuationRunId`. Repeated or concurrent completion returns the stored
continuation without creating another Run. An archived Bot completes cleanup without
starting new work. Only after that transaction commits does the settling caller call
`wakeRun`; a lost wake remains recoverable from the durable queued Run. The generic
next-Computer wake excludes that continuation so it is not enqueued twice. Cleanup failure
leaves the request pending, retains the Computer lease against reclaim, and creates no
continuation, so ordinary queued recovery cannot start work before teardown finishes.

P1-02 verification covers 24 focused files / 569 tests and 15 serial PostgreSQL files /
180 tests. The final scoped Biome check covers 44 files. On 2026-11-28 the full workspace
typecheck passed 24/24 tasks, repository checks passed 171/171, and the full build passed
7/7 tasks. Scope-external fixture, type, and shared-primitive blockers were repaired without
changing any check baseline. The Codex startup-deadline, interrupt-acknowledgement,
terminal-immutability, live-child detection, initialization-cancellation, fatal-startup
handler, and readiness-cancellation regressions each failed before their fixes and passed
afterward. Shared POSIX/Windows process-tree tests also cover leader-exit cleanup, Job
ownership, idempotency, and missing-PID spawn failures.
The retained-Computer wake regression likewise failed before the guard fix and passed after
it, and independent review of that guard found no further issue. The broad review and
follow-up guard review are complete with no remaining actionable findings. The latest
Codex run passed 36 tests and the shared process-tree suite passed 9 tests; their combined
run passed 45/45, and a second Codex run passed 36/36. The local-model endpoint suite passed
3 tests, the desktop command suite passed 14 tests, and the load-sensitive supervisor
ordering and Compose smoke suites passed 2 and 12 tests respectively. Follow-up review of
the repaired Codex lifecycle, Windows and POSIX process ownership, cancellation precedence,
readiness cancellation, and terminal-state handling confirmed the original missing-PID
finding was resolved. That review also found a readiness-test creation race; the test now
waits for the descendant marker before aborting, and a focused follow-up review found no
remaining actionable issue. The latest six-file Biome check and `git diff --check` passed.
Full-repository Lint diagnostics, native Windows execution, and real provider, Computer,
device, and E2E verification remain outside the evidence claimed here.

### Cooperative pause and resume

Pause is cooperative, not an abort of an in-flight model or tool call. For a `running`
or `leased` Run, the API locks Thread → active Bot → Run, sets `pausedAt`, increments
`pauseGeneration`, and stores the idempotent `pausing` result in one transaction. The
persisted status and lease remain active. Queued Runs are cancelled rather than paused.
No `run.pause.requested` event is emitted; `pausedAt` is the durable request marker.
Control paths lock the affected Threads before their active Bots and Runs, and timeout
cleanup completion locks Thread → Bot → RunControlRequest. Run claiming and worker lease
release use the same order. Computer lease acquisition locks the Bot before checking its
current lease and pending cleanup. Cancellation and timeout cleanup creation therefore lock
every affected Bot in deterministic order after their Threads and before terminal Run updates,
lease snapshots, or durable cleanup rows; this serializes snapshot creation with acquisition
instead of leaving a check-to-insert race. While cleanup remains, acquisition refuses even an
expired lease, release retains it, and the worker
wakes neither the next Computer Run nor Runs waiting on that chat. Once every required
teardown step succeeds, cleanup completion wakes the next due Computer Run and queued
routine/bot-message Runs waiting on that chat. The timeout continuation is excluded from
the generic Computer wake and woken once by the settling caller. This matches Bot updates
and helper creation and avoids inverse lock cycles. Single-Run cancellation locks the root
Thread first, discovers active direct-child Threads, then locks every affected Thread and Bot
in deterministic order before locking the root and child Runs. This prevents new helper
children from entering the cancellation snapshot while it is being built.

The worker observes the marker at a safe runtime boundary. A quiet model call triggers
the one-second lease watchdog, which aborts only the pause controller; the main run
controller stays live until the call finishes. The Pi hand-back gate permits a pause
after a complete model-only turn, but not with pending tool joins, pending shells, a
failed hand-back, an already terminated reply, or another host pause. After the runtime
returns a complete checkpoint, the worker locks the Thread and then the Run and
verifies Space, Thread, Bot, `running` status, owner, fence, and pause marker before
writing anything. The encrypted checkpoint, `running -> waiting_input` transition,
lease release, Attempt completion, Task wait, and version-1 `run.paused` event then
commit atomically. A replaced worker returns no result and writes no checkpoint or
pause event.

A live worker keeps renewing its Run and Computer leases while confirming a pause,
including during drain. The Run claim predicate itself requires `pausedAt: null`, so a
stale pre-pause snapshot cannot be claimed after the pause request commits. Another
worker cannot claim or directly start a Run with a non-null pause marker. If setup parks
the Run for a fresh attempt or releases a takeover hold, it explicitly clears the
pending pause marker; the pause request is abandoned rather than leaving a queued or
takeover row that neither resume nor recovery can reclaim. The user can request another
pause after the Run starts again. If a live pause
lease expires before confirmation, recovery clears only that expired pending marker and
allows takeover. Confirmed `waiting_input` pauses are never cleared by this recovery path.
Only the transaction that records the pause request publishes its Space signal; a replay,
concurrent duplicate, or unique-conflict resolution returns the stored result without
repeating the callback. If that post-commit publish fails, the HTTP request can fail even
though pause committed; rereading the Run shows the durable `pausing` request.

Resume requires `waiting_input`, a non-null marker, the exact generation, an active Bot,
and a Space that accepts work. It queues the same Run and Task, clears `pausedAt` and
`wakeAt`, writes version-1 `run.resumed`, and commits the control result atomically.
The committing request then wakes the same Run and publishes the Space signal. A stale
generation returns conflict; a repeated key returns the original result. Resume does
not create a new Run or reset the checkpoint, Attempt history, or pause generation.

Deploy workers that understand `pausedAt` first, drain all old workers, and only then
expose pause/resume. Old workers ignore the marker and could otherwise continue running
or overwrite pause state. The migration only adds a nullable timestamp and a zero
default integer, so old schemas and clients remain readable. For rollback, stop new
pause/resume requests, resume or cancel every confirmed pause, drain workers, and keep
the additive columns and control records. Do not drop them while committed results or
paused Runs still exist.
