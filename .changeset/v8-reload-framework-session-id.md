---
"@wdio/browserstack-service": patch
---

Refresh the framework session id on `reloadSession()` so tests that run after a reload are reported against the new session instead of the first one.
