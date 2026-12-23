# Client session

`scripts/ui/cli.mjs` opens the real client of a user interface, operates it and
records what it does. Three parts keep it independent of a project:

| Part | Knows | Where |
|---|---|---|
| host | which request may leave, the records, the secrets, the timebox | `scripts/ui/host.mjs` |
| driver | how to operate one kind of client | `scripts/ui/drivers/`, or a file of the project |
| client | the address, the operation names, the reads, the login | `.stepwitness/harness/clients.json` |

| Built-in driver | Opens |
|---|---|
| `web` | Any page that a browser opens. |
| `wechat-page` | A web page inside WeChat, such as one of an official account. See "WeChat". |

For another kind of client, see "A driver of the project".

## Order of work

1. Write the client in `clients.json`.
2. Run `doctor`. It proves on a local fixture that the driver stops a write in
   every way that it lists. If it fails, repair what it names before you open the
   client.
3. Run `open` in the background with its output in a log file. Wait for the line
   `ready` or `error`.
4. Read what the first open stopped. Trace each stopped query to the data layer.
   Add each query that is proven read-only to `reads`, then close and open again.
   The client is ready when the opening stops nothing but writes and queries that
   you left out on purpose.
5. Send actions with `do`, then `close`.

```
node scripts/ui/cli.mjs doctor --clients FILE --client NAME
node scripts/ui/cli.mjs open  --clients FILE --client NAME --run RUN_DIR [--minutes N]
                              [--scenario ID] [--allow-writes --guards FILE]
node scripts/ui/cli.mjs do    --run RUN_DIR --client NAME (--steps FILE | JSON) [--full]
node scripts/ui/cli.mjs close --run RUN_DIR --client NAME [--reason TEXT]
```

`do` exits 0 when every action worked, 1 when one failed, 2 when it could not
start. `--minutes` is the timebox, 30 by default. When it ends, the session closes.
`close --reason` goes on record as the reason for an early end.

Give `--scenario` when the session runs one scenario that writes. The ledger then
holds its calls under that ID. Without it, `results close` cannot tell which
scenario sent a call, and reports it. Open one session for each such scenario.

A verdict on what the screen shows goes into a results file like any other: a
script opens a run with `layer: 'page'` and an adapter in code (`fn`) that returns
the text of the snapshot, and checks it with `s.check` (INTERFACE-CHECK.md,
"Library").

## The client file

```json
{
  "shop-admin": {
    "driver": "web",
    "target": "test", "shared": true, "simulated": [],
    "uncovered": { "redirect": "route trace R1 shows no redirects", "workerSocket": "bundle review W1 shows no workers" },
    "origins": ["https://api.shop.example"],
    "operation": { "from": "body", "field": "method" },
    "params": "args",
    "outcome": { "success": "success", "code": "errorCode", "message": "errorMsg" },
    "reads": ["Order.query", "GET /user/current"],
    "redact": ["phone|email"],
    "options": { "url": "https://admin.shop.example/#/orders", "cookies": { "file": "../../.local/cookie.txt", "url": "https://api.shop.example" } }
  }
}
```

| Field | Rule |
|---|---|
| `driver` | The name of a built-in driver, or the path of a driver file. Paths start at the folder of `clients.json`. |
| `target`, `shared` | The environment as `run.json` names it, and whether other people use it. |
| `simulated` | What a stand-in replaces on the way of this client, such as a made-up login. An empty list states that nothing is. |
| `origins` | The origins of the system. A request to another origin is named with its full address, so it never matches a name of the system. The default is the origin of `options.url`. |
| `operation` | Where the name of an operation is. `from` is `path` (default, as in `POST /orders/save`), `body`, `header` or `query` with a `field`, or `graphql` (as in `query Orders`). |
| `params` | The field of a JSON body that holds the parameters, for a protocol that wraps them. |
| `outcome` | The field that says success, and those of the code and the message. `equals` gives the value that means success when it is not `true`. Give a list when services name a field differently; the first one present counts. A business response without a named field is `unavailable`, including an empty body, an array or a login page. Read-only document loads and WebSocket handshakes use transport status. Without `outcome`, HTTP status decides for reads. A write without a business rule stays unknown. |
| `writeStatus` | Only for an operation whose contract defines HTTP 204 as success, e.g. `{"POST /orders/save": 204}`. |
| `reads` | The operations proven read-only. `*` stands for any text. |
| `redact` | Patterns of field names that hold personal data. Tokens, passwords and cookies are removed without it. A name counts at any depth, also inside a value that is itself JSON text. A name in other text, such as XML in a JSON field, does not count: name the field that holds the text. |
| `uncovered` | For a shared target, the basis for each kind of request that the driver cannot stop, by its ID. |
| `options` | For `web`: `url`, `cookies` (a file that holds one Cookie header, and the address that it is for), `context` (viewport, locale, user agent), `initScript`, `proxy` (`auto`, `system`, `direct` or an address), `channel`, `executablePath`, `playwright`. |

Name the file of a cookie or a token. Never copy its value into `clients.json`.

What you `fill` into a password field stays out of the records. It is still in the
command that you send, so prefer `cookies` for a login.

## What may leave

A request leaves only when one of these holds:

- It is the start page, or a GET for a static file such as a script or an image.
- Each of its operations is in `reads`.
- `effects.json` of the run directory traces it as `read-only`.
- The session has `--allow-writes --guards FILE`, and the write boundary of
  WRITE.md admits the call. The attempt goes on the ledger first.

Every other request is stopped and recorded, a GET too. A traced write stays
stopped in a read-only session, also when `reads` names it.

Every page write needs a guard for its operation, even a local create. The guard
checks the actual identifiers and quantity. Without it the request stays blocked.
On a shared target give `uncovered.redirect` and `uncovered.workerSocket` for
`web` and `wechat-page` before opening. Cite the route and worker traces, even
when they show that the page uses neither. Leave the page unverified if you
cannot establish that those paths are safe.

These limits of `web` belong in the report when they matter:

- The browser follows a redirect that the server answers with. The output names a
  next address that is not in `reads`. Trace where the operation redirects.
- The page does not get `SharedWorker`, `WebTransport` and `fetchLater`, because
  their requests pass the browser's interception. A page that needs one of them
  can behave differently.
- A WebSocket that a worker of the page opens is neither stopped nor on record. The
  output names each worker that the page starts. Read its script before you go on.
- If connections to the same WebSocket URL open concurrently, their open events
  cannot identify a route. The host records those outcomes as `unavailable`.
  Close those connections before trying the address again. Retain both outcomes.

## Actions

An action is an object with `do`. A list stops at the first action that fails.

| `do` | Fields |
|---|---|
| `snapshot` | `within` (a target), `depth`. It returns the page as text. |
| `screenshot` | `name` |
| `click`, `hover`, `check`, `uncheck` | `target` |
| `fill`, `type`, `select`, `upload` | `target`, `value`. `upload` takes the file input or the button that opens the file dialog. A relative path starts at the folder where you run `do`. |
| `press` | `value` (a key), optional `target` |
| `scroll` | `target`, or `x` and `y` |
| `wait` | `target` with optional `state`, or `ms` |
| `open`, `back`, `forward`, `reload` | `url` for `open` |
| `closePage` | none. It closes a page that the last action opened, and goes back to the page before. A new page whose document was stopped closes by itself. |
| `dialog` | `value`: `accept` or `dismiss`, for the dialogs that follow. Until you send it, each dialog is dismissed. |
| `fail` | `operation`, `as` (`"offline"` or `{ "status": 500, "body": {...} }`), `times`. The next such request fails and does not leave. |
| `restore` | Ends the failures that are left. |

A target is one of `ref` (the ID in the latest snapshot), `role` with `name`,
`label`, `placeholder`, `text`, `testId` or `css`. `within`, `nth` and `exact`
narrow it. Prefer `ref` for a control that has no name.

Give `control` with the ID of the inventory when you operate a counted control.
The action then goes on record with its evidence. For a control that you leave
alone, send `{ "do": "click", "control": ID, "skipped": REASON }`.

### Evidence for a control

By default the host uses the action's own snapshot or screenshot, or takes a
snapshot after the action. The CLI shows requests seen during that time as
`observed`. A request that arrives during a click may belong to a previous
search or a timer.

When the journey supplies distinguishing parameters, you can name them on
the action. For example, use the unique search value of this step.

```json
{"do":"click","target":{"role":"button","name":"Search"},"control":"list/search","label":"search-7","matchRequest":{"op":"POST /orders/query","params":{"filter":"order-7"}}}
```

`matchRequest` needs a single operation and a nonempty set of parameters.
Each named value must match exactly. Use only nonsecret values. The CLI marks
candidates `matched`. Only a single matching request with a capture line by the
end of the action can replace the snapshot. A missing, duplicate, batched or
still pending match leaves the snapshot in place. A label marks matching
requests only. Never reuse the label as proof that a control sent a request.
A match does not change the gate or establish that the backend received it.

The output gives each request's outcome, parameters and capture line. `waiting` counts the requests that had no answer when the action ended;
`late` names them when the answer comes. `STOPPED` is the gate. `INJECTED` is a failure that you set. Put several
actions into one list when you do not need to look between them.

## Records

They lie in `RUN_DIR/ui/{client}/`:

| File | Use |
|---|---|
| `capture.jsonl` | `request-capture/1`, for capture-check. Its header carries the target and the stand-ins. |
| `actions.jsonl` | `control-actions/1`, for `results reached`. |
| `requests.jsonl` | Each request with its parameters and its answer, without headers. Secrets go out by field name before a JSON answer over 200,000 characters is cut to its head. An answer without named fields, such as XML or plain text, is kept by its length only. |
| `snapshots/`, `shots/` | What the actions returned. |
| `session.json` | The times, the timebox, the driver and its limits. |

Check captures of different clients separately when they send the same operation.
A combined check of that operation cannot attribute the result to either client.

A session that you open again in the same run directory adds to the same files. If
`target` or the stand-ins changed, it does not open: the header of the capture speaks
for every line. Give it another client name.

If the process of a session was killed, the next `open` names the files that it left.
Reconcile the write ledger first. Then remove those files and open the session again.

## WeChat

### A page inside WeChat

`wechat-page` is `web` with the screen and the browser name of a phone in WeChat.
The page keeps its own script of the platform. The app around it is a stand-in, and
the records say so: a pass does not show that the signature of the page is right or
that a payment works. The output names each function that the page calls, as in
`note app: the page called getBrandWCPayRequest`. A payment answers "cancelled".
To see another branch, give the answer under `options.bridge`, as in
`{ "getBrandWCPayRequest": "get_brand_wcpay_request:ok" }`.

A new visitor goes to the login of the platform. When a script of the page sends
them there, the request is stopped. When the server answers with a redirect, the
browser follows it, and the output names the address. Give the session of a test
user as `cookies`, so that no login is needed. If the system has a test login that
makes up the user, add it to `simulated`.

### A message callback

The callback of an official account is an interface with no page.
`scripts/interface-check/adapters/wechat-callback.mjs` sends messages and events to
it, signed as the platform signs them. Its head states the file that it reads and
the names of the operations. A callback usually writes, so trace it first. Check at
least the address check, a wrong signature, the same `MsgId` twice, and `inTime`:
the platform sends a message again when no answer came in 5 seconds. An answer that
the platform refuses is an `error` with its reason, such as `incomplete-reply`,
`answer-not-encrypted` or `answer-appid`.

## A driver of the project

Write one when no built-in driver opens the client. The head of
`scripts/ui/host.mjs` states the contract, and `scripts/ui/drivers/web.mjs` is an
example. Give its path as `driver`. The host, the records and the tools stay as
they are.

- The driver asks `onRequest` before each request leaves, and waits for the
  answer. A gate that sits inside the client holds the request until then.
- It names each kind of request that it cannot stop in `uncovered`. On a shared
  target, the session opens only when the client gives a basis for each of them.
- It carries a `fixture` with one write for each way that the client can send a
  request. `doctor` counts what arrives at the server.
- It holds no address, no operation name and no login of a project.
