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
| `miniprogram` | A WeChat mini program, in the developer tools. See "WeChat". |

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
| `outcome` | The field that says success, and those of the code and the message. `equals` gives the value that means success when it is not `true`. Give a list when services name a field differently; the first one present counts. Without `outcome`, the HTTP status decides. |
| `reads` | The operations proven read-only. `*` stands for any text. |
| `redact` | Patterns of field names that hold personal data. Tokens, passwords and cookies are removed without it. |
| `uncovered` | For a shared target, the basis for each kind of request that the driver cannot stop, by its ID. |
| `options` | For `web`: `url`, `cookies` (a file that holds one Cookie header, and the address that it is for), `context` (viewport, locale, user agent), `initScript`, `proxy` (`auto`, `system`, `direct` or an address), `channel`, `executablePath`, `playwright`. |

Name the file of a cookie or a token. Never copy its value into `clients.json`.

## What may leave

A request leaves only when one of these holds:

- It is the start page, or a GET for a static file such as a script or an image.
- Each of its operations is in `reads`.
- `effects.json` of the run directory traces it as `read-only`.
- The session has `--allow-writes --guards FILE`, and the write boundary of
  SKILL.md admits the call. The attempt goes on the ledger first.

Every other request is stopped and recorded, a GET too. A traced write stays
stopped in a read-only session, also when `reads` names it.

A request does not tell the session which records it touches. A write that changes
existing records therefore needs a guard for its operation, on a local target too.

Two limits of `web` belong in the report when they matter:

- The browser follows a redirect that the server answers with. The output names a
  next address that is not in `reads`. Trace where the operation redirects.
- The page does not get `SharedWorker`, `WebTransport` and `fetchLater`, because
  their requests pass the browser's interception. A page that needs one of them
  can behave differently.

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

The output names each request with its outcome, its parameters and its line in the
capture. `STOPPED` is the gate. `INJECTED` is a failure that you set. Put several
actions into one list when you do not need to look between them.

## Records

They lie in `RUN_DIR/ui/{client}/`:

| File | Use |
|---|---|
| `capture.jsonl` | `request-capture/1`, for capture-check. Its header carries the target and the stand-ins. |
| `actions.jsonl` | `control-actions/1`, for `results reached`. |
| `requests.jsonl` | Each request with its parameters and its answer, without headers. |
| `snapshots/`, `shots/` | What the actions returned. |
| `session.json` | The times, the timebox, the driver and its limits. |

A session that you open again in the same run directory adds to the same files.

## WeChat

### A page inside WeChat

`wechat-page` is `web` with the screen and the browser name of a phone in WeChat.
The page keeps its own script of the platform. The app around it is a stand-in, and
the records say so: a pass does not show that the signature of the page is right or
that a payment works. The output names each function that the page calls, as in
`note app: the page called getBrandWCPayRequest`. A payment answers "cancelled".
To see another branch, give the answer under `options.bridge`, as in
`{ "getBrandWCPayRequest": "get_brand_wcpay_request:ok" }`.

The page sends a new visitor to the login of the platform, which is stopped. Give
the session of a test user as `cookies`. If the system has a test login that makes
up the user, add it to `simulated`.

### A mini program

`miniprogram` copies the project to a temporary directory, puts a gate before the
first line of the copy and opens it in the developer tools. The project stays as it
is. The driver needs three things that only the user can give:

- the developer tools, signed in, with the service port on (Settings, Security)
- the npm package `miniprogram-automator`
- the source or the build output, with an AppID that the signed-in user may use

For a framework such as Taro or uni-app, build first and give the output directory.
If the project uses npm packages, install and build them first (`cli build-npm`):
the copy holds `miniprogram_npm`, not `node_modules`.

| Option | Holds |
|---|---|
| `project` | The folder of `project.config.json`. |
| `url` | The page to open, as in `/pages/list/list?id=1`. The default is the first page. |
| `storage` | A JSON file with the storage to set before the program starts, such as the token of a test user. |
| `startMinutes` | How long the program may take to compile and start, 3 by default. |
| `cli`, `automator`, `appid` | The command line of the developer tools, the folder that holds the npm package, and another AppID, when the defaults do not fit. |

- The actions are `snapshot`, `screenshot`, `click`, `longpress`, `fill`, `press`
  (`Enter` in an input), `select`, `scroll`, `wait`, `open`, `back` and `dialog`. A target is `ref`, `role` with
  `name`, `text` or `css`. `dialog` with a text picks that line of a choice list.
- With another `appid`, the check of the allowed domains is off in the copy. A pass
  then does not show that the domains of the system are on the list.
- `wx.login` answers with a real code for the AppID in use. A system that is set up
  for another AppID refuses it. Then set `storage` and state the login as a stand-in.
- Cloud functions and payments appear as `POST https://weixin.invalid/...`. List a
  cloud function in `reads` only after you traced it. The cloud database, raw
  sockets and other cloud functions are not available to the program.
- A `web-view` is not loaded. Verify its page with `wechat-page`.
- `doctor` prints what the driver cannot stop for this program, such as the requests
  of a plugin. `session.json` holds the same list.
- The developer tools are not a phone. Name in the report what needs one, such as
  the camera, Bluetooth or a payment.

### A message callback

The callback of an official account is an interface with no page.
`scripts/interface-check/adapters/wechat-callback.mjs` sends messages and events to
it, signed as the platform signs them. Its head states the file that it reads and
the names of the operations. A callback usually writes, so trace it first. Check at
least the address check, a wrong signature, the same `MsgId` twice, and `inTime`:
the platform sends a message again when no answer came in 5 seconds.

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
