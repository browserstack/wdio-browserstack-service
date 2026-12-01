---
"@wdio/browserstack-service": patch
---

Report an SDK diagnostic event when a worker cannot create its WebDriver session (for example a new-session error or a `connectionRetryTimeout` hit while the session is starting), so failed session starts are visible in BrowserStack build diagnostics. Sending the event never affects the test run.
