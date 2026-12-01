# Session Lifecycle

Defines the HTTP legacy session store transitions, TTL expiration, and non-resurrection rules enforced by session middleware.

## Reading

- Rows match `(from, event)` uniquely and hold unconditionally (`state` is `holds`).
- States track a single session identifier lifecycle: `absent`, `active`, `expired`, or terminal `deleted`.
- `status` records the HTTP response code (`200`, `204`, `404`, or `0` for non-HTTP clock progression).

## Axes

| column  | part      | from                                                                                                                                 |
| ------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| from    | condition | tracked session state: absent, active, expired, or deleted                                                                           |
| event   | condition | operation: initialize-ok, initialize-refused, post-legacy, post-modern, get-stream, ttl-elapsed, delete, or suspended-post-completes |
| to      | outcome   | next state for the tracked session: absent, active, expired, or deleted                                                              |
| status  | outcome   | HTTP response status code or 0 when no HTTP request ran: 0, 200, 204, or 404                                                         |
| stored  | outcome   | whether the tracked session entry remains active afterward: yes or no                                                                |
| stamped | outcome   | whether response stamps a session header for this entry: yes or no                                                                   |

## Transitions

| id                   | from    | event                                   | to      | status | stored | stamped | why                                                                                          | state | today |
| -------------------- | ------- | --------------------------------------- | ------- | ------ | ------ | ------- | -------------------------------------------------------------------------------------------- | ----- | ----- |
| session-lifecycle-1  | absent  | initialize-ok                           | active  | 200    | yes    | yes     | Successful handshake initialization stores a fresh session entry and stamps the header.      | holds |       |
| session-lifecycle-2  | absent  | initialize-refused                      | absent  | 200    | no     | no      | Refused or non-ok initialization never stores a session or advertises a session header.      | holds |       |
| session-lifecycle-3  | absent  | post-legacy \| get-stream \| delete     | absent  | 404    | no     | no      | Missing or unknown session headers on non-handshake HTTP methods fail as not found.          | holds |       |
| session-lifecycle-4  | absent  | post-modern                             | absent  | 200    | no     | no      | Modern requests pass straight through middleware without minting or checking a session.      | holds |       |
| session-lifecycle-5  | absent  | ttl-elapsed \| suspended-post-completes | absent  | 0      | no     | no      | Sweeps or delayed completions with no minted entry leave the store empty.                    | holds |       |
| session-lifecycle-6  | active  | initialize-ok \| initialize-refused     | active  | 200    | yes    | yes     | Requests bound to an active session refresh its access time and keep the session stamped.    | holds |       |
| session-lifecycle-7  | active  | post-legacy \| get-stream               | active  | 200    | yes    | yes     | Valid legacy requests and SSE opens keep the active session alive and replay or stamp it.    | holds |       |
| session-lifecycle-8  | active  | post-modern                             | active  | 200    | yes    | no      | Modern invocations bypass the legacy session stamp even when a legacy session is stored.     | holds |       |
| session-lifecycle-9  | active  | ttl-elapsed                             | expired | 0      | no     | no      | Advancing the clock past the idle window makes the session overdue for sweep on next access. | holds |       |
| session-lifecycle-10 | active  | delete                                  | deleted | 204    | no     | no      | Explicit DELETE removes the active session from the store and returns no content.            | holds |       |
| session-lifecycle-11 | active  | suspended-post-completes                | active  | 200    | yes    | yes     | Completing a suspended request when still present refreshes the final access timestamp.      | holds |       |
| session-lifecycle-12 | expired | initialize-ok                           | active  | 200    | yes    | yes     | Sweeping removes the expired entry and an initialize call mints a clean active session.      | holds |       |
| session-lifecycle-13 | expired | initialize-refused                      | deleted | 200    | no     | no      | Sweeping drops the overdue entry and a refused initialization does not recreate it.          | holds |       |
| session-lifecycle-14 | expired | post-legacy \| get-stream \| delete     | deleted | 404    | no     | no      | Incoming requests sweep the overdue session first and then fail with unknown session.        | holds |       |
| session-lifecycle-15 | expired | post-modern                             | expired | 200    | no     | no      | Modern requests return downstream before idle session sweep executes.                        | holds |       |
| session-lifecycle-16 | expired | ttl-elapsed                             | expired | 0      | no     | no      | Further idle time on an already overdue session keeps it expired until swept.                | holds |       |
| session-lifecycle-17 | expired | suspended-post-completes                | deleted | 200    | no     | yes     | Re-asking the store sees the swept removal and prevents store resurrection after completion. | holds |       |
| session-lifecycle-18 | deleted | initialize-ok \| initialize-refused     | deleted | 200    | no     | no      | Original deleted session never returns even if initialization later mints a distinct id.     | holds |       |
| session-lifecycle-19 | deleted | post-legacy \| get-stream \| delete     | deleted | 404    | no     | no      | Subsequent HTTP calls carrying the ended session header remain rejected as not found.        | holds |       |
| session-lifecycle-20 | deleted | post-modern                             | deleted | 200    | no     | no      | Modern traffic continues to pass downstream unaffected after legacy session deletion.        | holds |       |
| session-lifecycle-21 | deleted | ttl-elapsed                             | deleted | 0      | no     | no      | Elapsed time does not alter an already deleted session entry.                                | holds |       |
| session-lifecycle-22 | deleted | suspended-post-completes                | deleted | 200    | no     | yes     | Concurrent deletion wins on store re-ask so completing a suspended request never resurrects. | holds |       |
