---
"@wdio/browserstack-service": patch
---

Send the `created_day` timestamp of SDK performance events in ISO UTC format (`YYYY-MM-DDTHH:MM:SS.ffffff UTC`), so events sent on the first twelve days of a month are no longer recorded against the wrong date.
