@echo off
rem Transparent Bench wrapper: Runner passes --baseurl, --key and prompt after `bench`.
rem A plain batch wrapper forwards every argument instead of dropping them.
"C:\Program Files\nodejs\node.exe" "C:\Users\qiu'xuan'yue\Doubao\chats\2026-11-16\new-chat\agent-harness\dist\cli.js" bench %*
