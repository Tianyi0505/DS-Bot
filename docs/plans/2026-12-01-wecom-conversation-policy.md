# WeCom admission and conversation policies

This deployment-specific extension was introduced on DS Bot 0.4.3 and is maintained against DS Bot 0.4.6. It does not change tool execution permissions or other IM platforms. Compatibility with the session pool must not restore the retired general-purpose background-task or foreground-handoff APIs.

## Bot settings

A Bot may store an `imPolicy` object. The Bot is the only settings owner, even when several WeCom connections use it. Connections contain transport and account information, not policy overrides.

```json
{
  "autoApprove": false,
  "sessionMode": "reuse",
  "idleMinutes": 30
}
```

`autoApprove` is a boolean. `sessionMode` is `reuse`, `new`, or `idle`. `idleMinutes` is an integer from 1 through 1440. The user-only Bot update accepts a complete three-field object and rejects missing, unknown, or invalid fields before changing the Bot. Models and external Bot APIs cannot change this policy. Duplicating a Bot does not copy automatic admission access.

The Bot settings page shows the choices above without writing them on mount. A Bot with no policy retains legacy routing until the user explicitly saves settings. Changing unrelated profile fields does not create or reset the policy. The connection settings page no longer edits or submits it. Although the policy belongs to the Bot, this extension still applies only to WeCom.

Auto-approval allows every pending request for an enabled WeCom connection once per second when its current default Bot permits it. It is deliberately opt-in. Anyone who can contact that WeCom bot can gain access. It does not approve tool calls, grant Main Bot status, or remove Private Bot restrictions. The existing first message creates a request; users send another message after being connected.

Admission reads the connection's default Bot. Conversation routing reads the actual resolved Bot, including a chat-specific target. A chat target never grants automatic admission. Rebinding a connection adopts the destination Bot's policy without copying settings between Bots.

## Existing connection migration

Store adoption migrates legacy `conn.wecom` settings into `bot.imPolicy` once, then removes the connection fields. Runtime and connection update endpoints do not retain a shadow fallback. A valid existing Bot policy takes precedence. A Bot with no explicit legacy settings remains unconfigured.

A single consistent legacy connection preserves its settings, including automatic admission and the 30-minute idle mode. Multiple sources must agree. Missing settings, conflicts, and invalid values cannot silently grant admission. Chat-specific targets contribute conversation requirements but never inherit the source connection's automatic admission permission.

Conflicts and invalid data become a stored `migrationReview` marker with safe effective settings of manual admission, source-isolated reuse, and 30 minutes. Review is not a return to the shared foreground. Bot settings explain the reason, keep edits as a local draft, and require an explicit Apply settings action before clearing the marker. The user patch cannot set migration metadata.

Migration leaves paired accounts, pending requests, source keys, durable receipts, journals, pointers, and unfinished tasks intact. Existing receipts and reservations remain authoritative for retries. Rebinding must not reinterpret an old request as new work or allocate it twice; an old request from a different binding remains fail-closed.

## Conversation policies

- `reuse`: continue the current conversation for this IM source.
- `new`: start a clean conversation for each ordinary business message.
- `idle`: continue while the gap since the previous business message is at most `idleMinutes`; start a clean conversation when the gap is greater.

A gap of exactly 30 minutes continues the previous conversation when the timeout is 30. Only successfully admitted ordinary business messages update the idle timestamp. Duplicate platform deliveries, card answers, and control commands do not.

Bots without explicit policy retain the existing foreground delivery behavior. Explicit policies use an independent IM task thread. Sharing a Bot's policy does not share its conversations. The source key still includes connection, chat, sender, binding, and Bot. This avoids moving the Bot's Web foreground conversation or continuing another sender's IM thread. Bot identity, permissions, workspace, and long-term memory remain shared; this is not a multi-tenant security boundary.

A clean thread does not inherit parent session history or foreground fallback context. Attachments must be uploaded to the exact receiving session. A stable request ID must be resolved before allocating a new thread so retries do not allocate or execute twice.

## Lifecycle and routing

Pairing has one internal state transition shared by manual approval and the one-second worker. Only the writable lock-owning process runs the worker. Disabled connections, other platforms, read-only processes, and disposed hosts cannot auto-approve.

IM threads use transport-specific lifecycle handling and managed Bot session ownership. DS Bot 0.4.6's retired general-purpose task delegation and foreground-handoff APIs remain retired. IM lifecycle handling must preserve exact routing for user messages, questions, views, approvals, output, and stop controls. Messages addressed to an IM thread must remain in its receiving inbox rather than being redirected to foreground. Verification must exercise the actual inbox-inserted event, not only the session passed to the prompt API. Completing a thread must not send its result to foreground. A reusable completed thread must reopen safely, and active pointers must survive legacy-task retirement, idle session unloading, and restart.

Card answers retain the task that created the card, regardless of the current policy or idle gap. They never create a new conversation. Old work may complete after a new conversation starts, without being interrupted or changing the new source pointer.

A prompt acknowledgement is not proof that DSH has admitted the message. Native inbox and user-message events confirm the exact receiving session before persisting the admission and idle pointer. A failed team-state save must remain retryable.

For IM tasks only, the trusted `ds-bot-own-memory` and `ds-bot-time-context` sources are internal context, not messages from another channel. They must not taint outbound IM routing. Web, API, and unknown RPC sources retain the existing isolation checks.

WeCom results use proactive `aibot_send_msg` with the destination in `chatid` for both direct and group chats. Each send waits for its correlated acknowledgement. Errors, acknowledgement timeouts, and disconnection must reject the send rather than report success. Results must not depend on an old inbound callback ID.

## Alternatives

We compared independent IM tasks with clean foreground parts. Foreground parts would replace `bot.sessionId` and race foreground handoff, stop, cards, and attachment routing. We chose explicit IM task ownership despite the wider lifecycle change because it preserves the Web conversation and allows old work to finish independently. We do not patch DSH or create unowned sessions in the adapter.

The settings-owner alternatives were a direct Bot aggregate and a separate Bot-indexed registry. We chose `bot.imPolicy` because the Bot already owns its saved profile and lifecycle. A registry would add joins, projection, clone rules, and cleanup without a separate lifecycle to justify it. Admission and conversation target resolution remain separate despite sharing this owner.

## Verification and rollout

Behavior tests cover strict Bot updates, user-only access, duplication safety, connection migration and conflicts, same-Bot connection isolation, resolved targets and rebinding, pairing idempotency and disposal, the three modes and timeout boundary, retransmission, attachments, exact card routing, output isolation, and lifecycle recovery. Build, generated-client checks, lint, and isolated native-model and browser checks supplement the tests.

The Bot ownership change is source-only until separately deployed. The current instruction is to verify, commit, and push without creating an MR or PR or automatically deploying. Do not modify live DSH data or read secrets or private conversation contents. Report baseline environmental test failures separately rather than weakening sandbox protections.
