---
"@wdio/browserstack-service": patch
---

- Fixed a test being reported as timed out in Test Reporting & Analytics when it reloads the session mid-test and the `afterTest` hook writes console output.
