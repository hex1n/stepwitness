# Service evidence

Use the project's real client, HTTP or RPC entry, worker trigger, callback, batch or command.
Observe transport, business result and required effects separately.
Validate identity, status and outputs before passing returned values downstream.
For a rejection, check the declared error and the absence of forbidden changes.

Choose authoritative observations for the claim. Read back through the business API, store or final consumer as appropriate.
Distinguish a cached view from a durable change. Correlate logs to the actual attempt.
For a batch, account for included, excluded and failed items. Verify the remaining work after a partial completion.

Separate acceptance, enqueue, handling, retries, dead letters and completion.
For a required delivery path, verify the matching delivery and its business effect.
Use the sender's contract for callback data. Distinguish connectivity, compatibility and consumption.
Identify any stubbed dependency and the corresponding untested behavior.

Use an event or bounded status queries for the same operation.
Record the deadline source, start event, last state and terminal outcome.
A confirmed breach of a promised deadline fails. An exhausted observation budget alone leaves completion inconclusive.
For uncertain writes, [reconcile before retry](replay.md#resume).
