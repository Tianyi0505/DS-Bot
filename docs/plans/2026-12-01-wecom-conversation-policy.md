# WeCom admission and conversation policies

This is a deployment-specific extension to DS Bot 0.4.3. It does not change tool execution permissions or other IM platforms.

## Connection settings

A WeCom connection may store a `wecom` object:

```json
{
  "autoApprove": false,
  "sessionMode": "reuse",
  "idleMinutes": 30
}
```

`autoApprove` is a boolean. `sessionMode` is `reuse`, `new`, or `idle`. `idleMinutes` is an integer from 1 through 1440. Missing settings use the values above. The API accepts partial updates and rejects invalid values. Other platforms cannot receive WeCom policy settings.

Auto-approval allows every pending connection request for an enabled WeCom connection once per second. It is deliberately opt-in: anyone who can contact that WeCom bot can gain access. It does not approve tool calls, grant Main Bot status, or remove Private Bot restrictions. The existing first message creates a request; users send another message after being connected.

## Conversation policies

- `reuse`: continue the current conversation for this IM source.
- `new`: start a clean conversation for each ordinary business message.
- `idle`: continue while the gap since the previous business message is at most `idleMinutes`; start a clean conversation when the gap is greater.

A gap of exactly 30 minutes continues the previous conversation when the timeout is 30. Only successfully admitted ordinary business messages update the idle timestamp. Duplicate platform deliveries, card answers, and control commands do not.

Connections without explicit WeCom settings retain the existing foreground delivery behavior. Explicit policies use an independent IM task thread. The source key includes connection, chat, sender, binding, and Bot. This avoids moving the Bot's Web foreground conversation or continuing another sender's IM thread. Bot identity, permissions, workspace, and long-term memory remain shared; this is not a multi-tenant security boundary.

A clean thread does not inherit parent session history or foreground fallback context. Attachments must be uploaded to the exact receiving session. A stable request ID must be resolved before allocating a new thread so retries do not allocate or execute twice.

## Lifecycle and routing

Pairing has one internal state transition shared by manual approval and the one-second worker. Only the writable lock-owning process runs the worker. Disabled connections, other platforms, read-only processes, and disposed hosts cannot auto-approve.

IM threads use the existing Bot task and part ownership machinery. They must preserve exact routing for user messages, questions, views, approvals, output, and stop controls. The foreground polling-gap interceptor must leave messages addressed to IM tasks in their receiving inbox; those tasks are not stale foreground sessions. Verification must exercise the actual inbox-inserted event, not only the session passed to the prompt API. Completing a thread must not send its result to foreground. A reusable completed thread must reopen safely, and active pointers must survive task retirement and restart.

Card answers retain the task that created the card, regardless of the current policy or idle gap. They never create a new conversation. Old work may complete after a new conversation starts, without being interrupted or changing the new source pointer.

A prompt acknowledgement is not proof that DSH has admitted the message. Native inbox and user-message events confirm the exact receiving session before persisting the admission and idle pointer. A failed team-state save must remain retryable.

For IM tasks only, the trusted `ds-bot-own-memory` and `ds-bot-time-context` sources are internal context, not messages from another channel. They must not taint outbound IM routing. Web, API, and unknown RPC sources retain the existing isolation checks.

WeCom results use proactive `aibot_send_msg` with the destination in `chatid` for both direct and group chats. Each send waits for its correlated acknowledgement. Errors, acknowledgement timeouts, and disconnection must reject the send rather than report success. Results must not depend on an old inbound callback ID.

## Alternatives

We compared independent IM tasks with clean foreground parts. Foreground parts would replace `bot.sessionId` and race foreground handoff, stop, cards, and attachment routing. We chose explicit IM task ownership despite the wider lifecycle change because it preserves the Web conversation and allows old work to finish independently. We do not patch DSH or create unowned sessions in the adapter.

## Verification and rollout

Behavior tests cover defaults and strict validation, pairing idempotency and disposal, the three modes and timeout boundary, retransmission, attachments, exact card routing, output isolation, and lifecycle recovery. Build, generated-client checks, lint, and an isolated mock-model smoke run supplement the tests.

The target deployment is go-live. The existing WeCom connection for 哦鱼鱼-配置校验 is to use `autoApprove: true`, `sessionMode: "idle"`, and `idleMinutes: 30`. The user explicitly requested automatic deployment, no backup copy, no PR, and no push. Stop the host and confirm exit before changing installed plugin files or saved configuration. Do not read secrets or private conversation contents. Report baseline environmental test failures separately rather than weakening sandbox protections.
