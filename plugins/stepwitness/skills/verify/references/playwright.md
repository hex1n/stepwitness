# Playwright for real web operations

Use an available authorized Playwright installation or project runner. Respect browser and account constraints.
When unavailable, check existing browser tools for equivalent actions and observations. Keep the required entry unchanged.

## Establish the path before using scarce data

Let the caller own startup, login and teardown. Share a compatible browser process.
Isolate actors and independent tests in separate BrowserContexts. Verify each principal.
Pass business keys between actors. Keep credentials and browser state outside the store.

Pass the live page into actions that share unfinished work. Use browser.newContext() then context.newPage()
when another page must coexist. Preserve the original page for continuation, even if a fresh page succeeds.
Close only owned resources after collecting evidence.

Navigate through the real menu. Locate controls within their frame or dialog, and rows by business key.
Confirm that controls and request observers work before using short-lived data.

## Complete the operation

1. Capture the starting view, subject and expected transition. Arm request and response observers before the gesture.
   For a shared endpoint, match operation, parameters, actor and object. Count all attempts, including retries and refusals.
2. Use the real controls for every required mutation. Wait for actionability, business responses and observable UI state.
   Check validation, cancellation and retained selection. Wait for bounded business signals instead of fixed sleeps.
3. Correlate the response, visible state and committed effect. Observe dependent actors before the next change.
   For independent readback, reopen through the product. Use a fresh context to test authentication.
4. For a missing request, prove the observer works, include the debounce and completion interval and exclude background traffic.
   Distinguish client validation, no dispatch and missing replies. Check which behavior the contract requires.

Use setInputFiles or the file chooser for required uploads. Separate local validation, transfer, processing and persistence.
Arm the download listener before a download. Save within the context lifetime and compare actual contents against an independent reference.
Check authorization for remote objects and processing before triggering either action.

Capture minimal redacted controls, request summaries and state changes. Inspect local traces when needed, including failures before submission.
Reuse [verified operations](assets.md#reuse-verified-methods). Direct calls cannot supply missing UI evidence.
