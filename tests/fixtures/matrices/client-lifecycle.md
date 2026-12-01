# Client Lifecycle

Defines the observable connection state transitions and outbound request admission rules for an MCP client over a transport.

## Reading

- Rows match `(from, event)` uniquely and hold unconditionally (`state` is `holds`).
- `from` and `to` name one lifecycle phase: `disconnected`, `negotiating`, or `connected`.

## Axes

| column    | part      | from                                                                                                        |
| --------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| from      | condition | client lifecycle phase: disconnected, negotiating, or connected                                             |
| event     | condition | lifecycle action: connect, handshake-accepted, handshake-rejected, disconnect, transport-closed, or request |
| to        | outcome   | next lifecycle phase: disconnected, negotiating, or connected                                               |
| connected | outcome   | whether connected property holds after transition: yes or no                                                |
| issued    | outcome   | whether an outbound non-discovery request is admitted: yes, no, or omitted                                  |

## Transitions

| id                  | from         | event              | to           | connected | issued  | why                                                                            | state | today |
| ------------------- | ------------ | ------------------ | ------------ | --------- | ------- | ------------------------------------------------------------------------------ | ----- | ----- |
| client-lifecycle-1  | disconnected | connect            | negotiating  | no        | omitted | Starting a connection opens transport negotiation before a version settles.    | holds |       |
| client-lifecycle-2  | disconnected | handshake-accepted | disconnected | no        | omitted | An accepted handshake requires an active negotiation attempt first.            | holds |       |
| client-lifecycle-3  | disconnected | handshake-rejected | disconnected | no        | omitted | Rejection before opening leaves the client disconnected.                       | holds |       |
| client-lifecycle-4  | disconnected | disconnect         | disconnected | no        | omitted | Disconnecting while already closed is an idempotent no-op.                     | holds |       |
| client-lifecycle-5  | disconnected | transport-closed   | disconnected | no        | omitted | Closing an idle transport leaves the client disconnected with no teardown.     | holds |       |
| client-lifecycle-6  | disconnected | request            | disconnected | no        | no      | Outbound tool or list requests fail immediately while disconnected.            | holds |       |
| client-lifecycle-7  | negotiating  | connect            | negotiating  | no        | omitted | Reentrant connect calls share the single in-flight negotiation attempt.        | holds |       |
| client-lifecycle-8  | negotiating  | handshake-accepted | connected    | yes       | omitted | Accepting a supported version settles negotiation and marks client connected.  | holds |       |
| client-lifecycle-9  | negotiating  | handshake-rejected | disconnected | no        | omitted | Incompatible discovery closes any opened transport and returns disconnected.   | holds |       |
| client-lifecycle-10 | negotiating  | disconnect         | disconnected | no        | omitted | Disconnecting mid-handshake supersedes negotiation and closes the transport.   | holds |       |
| client-lifecycle-11 | negotiating  | transport-closed   | disconnected | no        | omitted | Transport loss mid-handshake releases the connection and rejects requests.     | holds |       |
| client-lifecycle-12 | negotiating  | request            | negotiating  | no        | yes     | Active non-superseded negotiation admits outbound requests on the wire.        | holds |       |
| client-lifecycle-13 | connected    | connect            | connected    | yes       | omitted | Calling connect when already settled returns immediately without reopening.    | holds |       |
| client-lifecycle-14 | connected    | handshake-accepted | connected    | yes       | omitted | Settled connections remain connected if a duplicate acceptance arrives.        | holds |       |
| client-lifecycle-15 | connected    | handshake-rejected | connected    | yes       | omitted | Settled connections stay active until closed or superseded.                    | holds |       |
| client-lifecycle-16 | connected    | disconnect         | disconnected | no        | omitted | Disconnecting drains pending requests, closes transport, and leaves connected. | holds |       |
| client-lifecycle-17 | connected    | transport-closed   | disconnected | no        | omitted | Unexpected transport closure drains pending calls and clears connected state.  | holds |       |
| client-lifecycle-18 | connected    | request            | connected    | yes       | yes     | Connected clients stamp modern metadata and issue requests on the transport.   | holds |       |
