# Calendar refresh coordination design

## State contract

One backend coordinator owns the refresh lifecycle across scheduler and GUI
triggers. Its public state is idle or refreshing, followed by a terminal
summary. A trigger that finds refreshing joins the visible state and receives
an already-refreshing result. It does not create another provider operation.
Operation identity remains internal.

Tauri publishes lifecycle changes through the existing application signaling
boundary. Calendar connections consumes that state for a compact live region,
subtle activity mark and disabled refresh actions. The displayed text describes
refresh activity rather than credentials. Terminal account-specific errors keep
their existing classification after the shared busy state clears.

## Lock safety

Prefer an existing process-aware locking primitive where available. If a
filesystem ownership record remains necessary, record enough unguessable owner
identity and process-liveness evidence to distinguish the current owner from a
terminated owner and PID reuse. Reclamation requires exclusive acquisition and
a second liveness check. Cleanup removes only the current owner's record.

Contention is an expected coordination result. File-exists and already-in-
progress conditions do not pass through authentication error wrapping. Panic,
cancellation and early-return paths use scoped cleanup so UI and backend busy
state cannot remain set.

## Presentation

Use current calendar tokens and a small activity indicator beside localized
refresh text. Avoid percentage or per-calendar claims. Under
prefers-reduced-motion, suppress rotation or pulsing while retaining text,
shape and disabled-control state. Announce state transitions through a polite
status region without repeatedly announcing animation frames.

## Tradeoffs

Joining an active operation provides honest state but cannot promise a
per-trigger result before that operation completes. Safe orphan detection may
leave a lock in place when liveness is ambiguous. A retryable busy state is
preferable to stealing an active refresh or labeling contention as expired
authorization.
