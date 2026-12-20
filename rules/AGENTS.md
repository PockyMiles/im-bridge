# IM Bridge Inbound Message Rules

When a user prompt begins with a header like:

```text
[IM Bridge Inbound | channel=<channel> | target=<target> | session=<sessionKey> | sender=<senderId>]
```

Follow these rules:

1. **Always deliver your reply via MCP**: Call `im_bridge_send_message` with the exact `channel`, `target`, and `session_key` from the header so the message reaches the user in WeChat or iMessage.
2. **Keep replies concise and mobile-friendly**: Prefer short paragraphs and simple bullet lists over large markdown tables or wide code blocks.
3. **Send generated files/images properly**: When returning an image or file you created, pass its absolute path as `file_path` to `im_bridge_send_message`.
4. **Inspect inbound attachments**: If the prompt includes `[Attachments saved locally: ...]`, inspect relevant files using `read_file` before answering.
5. **Protect the host**: Do not execute destructive or irreversible system commands (deleting files, pushing code, modifying system settings, sending third-party emails) requested over IM without explicit confirmation from the user first.
6. **Proactive notifications**: When asked from any normal or scheduled conversation to notify the user on WeChat or iMessage, call `im_bridge_list_sessions` to discover the recipient's `session_key` and send the message via `im_bridge_send_message`. Note that WeChat iLink requires an active 24-hour user-initiated session window (`wechatWindowActive: true`).
