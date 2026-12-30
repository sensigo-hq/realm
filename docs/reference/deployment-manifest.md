# Deployment manifest (`realm.yaml`)

<!-- description: Reference for realm.yaml, a project's settings file: its top-level keys and their rules, where Realm looks for the file, and what a run records about it. -->

`realm.yaml` holds a project's settings: how each adapter, handler and processor is built, where secrets come from, how gates are posted to Slack, and which models the steps go to. This page lists its 8 top-level keys, the rules for each, where Realm looks for the file, and what a run records about it. Every message shown came from a run of `realm` against a project at `/srv/shop`.

For a walk through a first `realm.yaml`, see [Deploy a project](../guides/deploy.md).

## Where Realm looks for it

Realm reads one file: `realm.yaml` in the top folder of the workflow's project. The project is the nearest folder, at or above the workflow's folder, that holds a `package.json` or a `.git`. If no folder above has either, the workflow's own folder is the project.

| The file is                                                | What happens                                                                |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| In the project's top folder                                | It is read.                                                                 |
| Absent                                                     | Nothing is built from settings. Only the `filesystem` adapter is available. |
| Between the workflow's folder and the project's top folder | The workflow is refused, with the message below.                            |
| Above the project's top folder                             | It is not read, and nothing says so.                                        |
| Named `realm.yml`                                          | It is not read, and nothing says so.                                        |

```text
Error loading extensions: Deployment manifest at '/srv/shop/w/realm.yaml' will NOT be loaded — manifests are read only from the deployment root '/srv/shop/realm.yaml'. Move it to '/srv/shop/realm.yaml' (the nearest package.json/.git ancestor of the workflow), or add a package.json/.git at '/srv/shop/w' to make that the deployment root.
```

Realm records the project's folder when a workflow is registered, and reads `realm.yaml` from that folder for every run of the workflow. A workflow that was not registered from a folder has no project. For those, `--project <dir>` on `realm mcp`, `realm serve` and `realm agent` names the project to use. See [Deploy a project](../guides/deploy.md#workflows-that-have-no-project).

## The file

```yaml
version: 1

secrets:
  sources: [dotenv]
  dotenv: config/prod.env

adapters:
  stock:
    use: http
    config:
      base_url: https://stock.example.com
      auth: { type: bearer, token: '${secret:STOCK_API_TOKEN}' }

handlers:
  order_total:
    use: ./handlers.mjs#makeTotal
    config:
      unit_price: 12.5

processors: {}

notifiers:
  slack_gate:
    type: slack
    config:
      bot_token: '${secret:SLACK_BOT_TOKEN}'
      channel_id: '${secret:SLACK_CHANNEL_ID}'
      app_token: '${secret:SLACK_APP_TOKEN}'

runner:
  models:
    claude-sonnet-4-6: openai:gpt-6.1
  cache:
    economics: config/economics.yaml
  wait_for_model: 1h
```

| Key          | Required | Holds                                                                                                                                                                     |
| ------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`    | Yes      | `1`.                                                                                                                                                                      |
| `secrets`    | No       | Where secret values come from.                                                                                                                                            |
| `adapters`   | No       | The adapters to build, by name.                                                                                                                                           |
| `handlers`   | No       | The handlers to build, by name.                                                                                                                                           |
| `processors` | No       | The processors to build, by name.                                                                                                                                         |
| `notifiers`  | No       | One notifier, `slack_gate`, which posts gates to Slack.                                                                                                                   |
| `runner`     | No       | Which models the steps are sent to and how long a step waits for its model (both added after version 0.51.0), and the prices the runner pays. Added after version 0.47.0. |
| `disclosure` | No       | The environment variables whose values Realm shows. Added after version 0.47.1.                                                                                           |

Any other key is refused, at every level except inside a `config` block:

```text
Error loading extensions: Deployment manifest '/srv/shop/realm.yaml' is invalid:
  manifest: unknown key 'adapter'
```

A section may be empty or left out. A file that is empty, has no `version`, or has another `version` is refused:

| The file         | Message                                                                               |
| ---------------- | ------------------------------------------------------------------------------------- |
| Is empty         | `manifest: must be object`                                                            |
| Has no `version` | `manifest: must have required property 'version'`                                     |
| Has `version: 2` | `manifest/version: must be equal to constant`                                         |
| Is not YAML      | `Deployment manifest '/srv/shop/realm.yaml' is not valid YAML: …`, with the position. |

## `adapters`, `handlers`, `processors`

Each of the three is a map from a name to an entry. The name is the one a workflow uses: `adapter: stock` in a service, `handler: order_total` on a step. An entry has 2 keys:

| Key      | Required | Holds                                                                                         |
| -------- | -------- | --------------------------------------------------------------------------------------------- |
| `use`    | Yes      | What builds the thing: the name of a built-in adapter, or a code file and one of its exports. |
| `config` | No       | Settings handed to what `use` names. Any shape. Secret references are allowed in its strings. |

### `use` with a built-in adapter

For an adapter, `use` may be one of 10 names: `github`, `slack`, `http`, `airtable`, `gorgias`, `shopify`, `notion`, `parcelpanel`, `filesystem`, `mock`. The settings each one takes are in [Adapters](adapters.md). The manifest has no catalogue for handlers or processors; the built-in handler `check_quotes` needs no entry.

### `use` with a code file

A value that contains a `/`, or ends in `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts`, names a code file. The path is taken from the folder of `realm.yaml`. After `#` comes the name of an export. Without `#`, the default export is used.

```yaml
handlers:
  order_total:
    use: ./handlers.mjs#makeTotal
    config:
      unit_price: 12.5
```

The export is a function. Realm calls it once, with the entry's name as `id` and the entry's `config` with its secrets filled in, and uses what it returns:

```js
export function makeTotal({ id, config }) {
  return {
    id,
    async execute(inputs) {
      return { data: { total: 4 * config.unit_price } };
    },
  };
}
```

A handler must have an `execute` function, an adapter the functions listed in [Project extensions](project-extensions.md), and a processor a `process` function.

Realm registers a processor under its name. No workflow field uses one.

### Refusals

| The entry                                             | Message                                                                                                                                                                                                                                                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has no `use`                                          | `handlers.show needs 'use:' — a catalog name (adapters) or a module reference './path.js#Export'.`                                                                                                                                                      |
| Has a key other than `use` and `config`               | `manifest/handlers/show: unknown key 'uses'`                                                                                                                                                                                                            |
| Is a handler or processor with a built-in name        | `handlers.show — there is no built-in catalog for handlers; use a module reference './path.js#ExportName'.`                                                                                                                                             |
| Is an adapter with an unknown name                    | `adapters.crm — unknown catalog adapter 'salesforce'. Valid catalog names (realm v0.46.0): github, slack, http, airtable, gorgias, shopify, notion, parcelpanel, filesystem, mock. For a custom adapter use a module reference './path.js#ExportName'.` |
| Gives `config` to `filesystem` or `mock`              | `adapters.files — catalog adapter 'filesystem' takes no config; remove the 'config:' block.`                                                                                                                                                            |
| Names a file that is not there                        | `Cannot resolve manifest module './nope.mjs' (from '/srv/shop/realm.yaml', resolved: /srv/shop/nope.mjs): ENOENT: no such file or directory, lstat '/srv/shop/nope.mjs'`                                                                                |
| Names a file outside the project                      | `Deployment manifest module '../outside.mjs' resolves to '/srv/outside.mjs', which is OUTSIDE the deployment root '/srv/shop'. Manifest 'use:' modules must live within the deployment root — …`                                                        |
| Names an export the file does not have                | `handlers.show — module './handlers.mjs#makeNothing' has no export 'makeNothing'. Available exports: default, makeShow, makeStrict, notAFunction.`                                                                                                      |
| Names an export that is not a function                | `handlers.show — './handlers.mjs#notAFunction' must export a FACTORY (ctx: { id, config }) => instance; got object.`                                                                                                                                    |
| Builds a thing without the function its kind needs    | `Extension processor 'clean' in '/srv/shop/realm.yaml#processors.clean': missing callable 'process' — processors must implement 'process' per the @sensigo/realm Processor interface.`                                                                  |
| Has a name that a workflow's code file also registers | `Extension handler 'order_total' is declared by both '../reg.mjs' and the deployment manifest '/srv/shop/realm.yaml' — manifest entries and code-module exports share one namespace; names must be unique.`                                             |
| Is built by a function that throws                    | `constructing handlers.show (use: ./handlers.mjs#makeStrict) failed: bad token [REDACTED]`                                                                                                                                                              |

Each message follows `Error loading extensions: Deployment manifest '/srv/shop/realm.yaml':` or stands on its own after `Error loading extensions:`.

An adapter entry named `filesystem` replaces the built-in one, with a notice:

```text
[realm] manifest adapter 'filesystem' overrides the built-in adapter 'filesystem'.
```

## Secret references

A string inside a `config` block may hold `${secret:NAME}`. `NAME` is made of capital letters, digits and `_`. When Realm builds the entry, it replaces the reference with the secret's value.

With `SHOP_TOKEN=tok_from_dotenv` in `.env`:

| In `config`                              | The function received                    |
| ---------------------------------------- | ---------------------------------------- |
| `token: ${secret:SHOP_TOKEN}`            | `"token": "tok_from_dotenv"`             |
| `header: "Bearer ${secret:SHOP_TOKEN}"`  | `"header": "Bearer tok_from_dotenv"`     |
| `list: ["${secret:SHOP_TOKEN}", 7]`      | `"list": ["tok_from_dotenv", 7]`         |
| `price: "$$5 and $${secret:SHOP_TOKEN}"` | `"price": "$5 and ${secret:SHOP_TOKEN}"` |

`$$` gives one `$`, so `$${secret:NAME}` is kept as text.

A reference is allowed in a string under `config`: in an adapter, handler or processor entry, or in `notifiers.slack_gate.config`. It is also allowed as the whole [`key` of a name](#a-name-with-its-own-address-and-key) under `runner.models` (added after version 0.51.0).

| The reference                  | Message                                                                                                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is in `use`                    | `handlers.show.use: '${secret:FILE}' is not allowed here — secret references are legal only inside string values under 'config', and as the 'key' of a name under runner.models.`   |
| Is in `secrets.dotenv`         | `secrets.dotenv: '${secret:WHERE}' is not allowed here — secret references are legal only inside string values under 'config', and as the 'key' of a name under runner.models.`     |
| Is in `runner.cache.economics` | `runner.cache.economics: '${secret:X}' is not allowed here — secret references are legal only inside string values under 'config', and as the 'key' of a name under runner.models.` |
| Has a name in small letters    | `malformed secret reference '${secret:lower}' at handlers.show.config.a — the form is ${secret:NAME} with NAME = [A-Z0-9_]+.`                                                       |
| Is not closed                  | `malformed secret reference '${secret:OPEN' at handlers.show.config.b — the form is ${secret:NAME} with NAME = [A-Z0-9_]+.`                                                         |

## `secrets`

| Key       | Default    | Holds                                                                               |
| --------- | ---------- | ----------------------------------------------------------------------------------- |
| `sources` | `[dotenv]` | Where Realm looks for a secret's value, in order. Each is `dotenv` or `env`.        |
| `dotenv`  | `.env`     | The file read for `dotenv`. A path from the folder of `realm.yaml`, or a full path. |

| Source   | Realm looks in                                 |
| -------- | ---------------------------------------------- |
| `dotenv` | The file, which holds one `NAME=value` a line. |
| `env`    | The environment of the Realm process.          |

In the `dotenv` file, a value in quotes (`'…'`, `"…"` or `` `…` ``) may span lines. A carriage return written in the file is read as a line break. Inside `"…"`, `\n` and `\r` are read as a line break and a carriage return, also after another backslash: `\\n` is a backslash and a line break. In a quoted value, every other character is kept as written: `\"` stays two characters, and so does `\\` unless `n` or `r` follows it.

The first source that has the name gives the value. With `SHOP_TOKEN=tok_from_dotenv` in `.env`:

| `sources`       | `SHOP_TOKEN` in the environment | Value used        |
| --------------- | ------------------------------- | ----------------- |
| Not set         | `tok_from_env`                  | `tok_from_dotenv` |
| `[env, dotenv]` | `tok_from_env`                  | `tok_from_env`    |
| `[env, dotenv]` | Not set                         | `tok_from_dotenv` |

The `realm` command also loads a file named `.env` in the folder it is started in into its own environment, or the file `DOTENV_CONFIG_PATH` names; a variable that is already set keeps its value, unless `DOTENV_CONFIG_OVERRIDE` is set in the environment it starts with (a line in that `.env` does not count; see [Environment and files](environment-and-files.md#the-env-file-in-the-current-folder)). So with `sources: [env]`, a secret in that file is found when `realm` loads that file; otherwise it is found only if its environment already holds it — for a `realm agent` that `realm listen` starts, that is listen's environment, which includes the keys listen loaded at start (from the `.env` of the folder it was started in, or the file `DOTENV_CONFIG_PATH` names).

| Case                                      | Message                                                                                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sources` is empty                        | `manifest/secrets/sources: must NOT have fewer than 1 items`                                                                                                    |
| `sources` has another word                | `manifest/secrets/sources/0: must be equal to one of the allowed values`                                                                                        |
| The file named by `dotenv` cannot be read | `Deployment manifest: its declared dotenv file '/srv/shop/config/prod.env' cannot be read: ENOENT: no such file or directory, open '/srv/shop/config/prod.env'` |

Without a `dotenv` key, a missing `.env` is not an error: it is a source with nothing in it.

To have a password service such as SOPS or 1Password fill the environment, see [Keep your keys in a password service](../guides/keys-from-a-password-service.md).

### A secret that is not found

A command that runs steps refuses to start:

```text
Error loading extensions: Deployment manifest: 1 secret(s) unresolved:
  handlers.show.config.token → ${secret:SHOP_TOKEN}
  handlers.show.config.header → ${secret:SHOP_TOKEN}
  handlers.show.config.nested.list[0] → ${secret:SHOP_TOKEN}
Searched sources (in precedence order): dotenv (/srv/shop/.env).
Fix: add the missing name(s) to your dotenv file, or declare 'env' in secrets.sources and export them in the daemon's environment.
```

The key of a name under `runner.models` is not in that list: only a run that sends a step to the name needs it, and `realm agent` refuses such a run (added after version 0.51.0).

`realm workflow validate`, `realm workflow register` and `realm workflow watch` print the same text as a warning, add one line, and go on with a stand-in value, `<sentinel:NAME>`, for each secret:

```text
⚠ Validating with SENTINEL credentials — execution paths still require real secret resolution.
Valid: show v1 (1 step)
```

`register` prints `Registering` in place of `Validating`. If a function refuses the stand-in value, its entry is skipped, with a warning:

```text
⚠ Deployment manifest '/srv/shop/realm.yaml': constructing handlers.show (use: ./handlers.mjs#makeStrict) failed: bad token [REDACTED] (sentinel mode — entry skipped)
```

`realm workflow test` always uses stand-in values and never reads the sources.

### Secret values in messages

When a function that builds an entry throws, Realm replaces every secret value of 4 or more characters in the message with `[REDACTED]`, and also the forms these programs print it in:

- JSON-escaped, as JavaScript's `JSON.stringify`, Python's `json.dumps` (every non-ASCII character as `\uXXXX`), Go's `json.Marshal`, PHP's `json_encode` (without its `JSON_HEX_…` flags), Perl's `JSON::PP`, jq's `tojson`, Newtonsoft.Json, Gson, System.Text.Json and Jackson write it, and inside another JSON string;
- in quotes with backslash escapes, as Python's `repr()`, `ascii()`, `unicode_escape` and `repr()` of bytes, Node's `util.inspect` (`console.log` of an object), PHP's `var_export` and `addslashes`, Perl's `Data::Dumper`, Go's `%q`, `%#v` and `%+q`, Rust's `{:?}` and `escape_default()`, Ruby's `inspect`, PyYAML's and js-yaml's double-quoted strings, Windows argument quoting (Python's `subprocess.list2cmdline`) and bash's `declare -p` write it, and with each `"` written `\"`;
- shell-quoted, as bash's xtrace, `${v@Q}` and `printf %q`, jq's `@sh`, Python's `shlex.quote` and BusyBox ash's xtrace write it; and with each `'` doubled (YAML single-quoted strings, SQL quoting), each `"` doubled (CSV quoting) or each `$` doubled (Makefiles, Compose files);
- with HTML or XML escaping, as Python's `html.escape` and `xml.sax.saxutils`, .NET's `SecurityElement.Escape`, jq's `@html`, lodash's `_.escape`, Ruby's `CGI.escapeHTML`, Go's `html.EscapeString` and PHP's `htmlspecialchars` write it;
- percent-encoded with upper-case hex, as JavaScript's `encodeURIComponent` and `encodeURI`, Node's `querystring.escape`, `URLSearchParams` and `URL`, Python's `quote`, `quote_plus` and `urlencode`, Java's `URLEncoder`, jq's `@uri`, PHP's `urlencode` and Go's `url.QueryEscape`, `url.PathEscape` and `url.UserPassword` write it;
- in base64 and base64url, also when other text was encoded with it (the forms GitHub's runner and Jenkins mask, and, when its base64 ends in `=` padding, each without its last character), and in lower- or upper-case hex.

It also replaces each line of a multi-line value that has 8 or more characters and no spaces or other blank characters. For every value, it also hides, in the same forms, the value with these escapes read once, and once more when the value's own text still holds a backslash (a key stored with its line breaks written as `\\n`), when that has 8 or more characters: `\n`, `\r`, `\t`, `\b`, `\f`, `\/`, `\\`, `\"`, `\uXXXX` and `\xHH` (a value that ends in a lone `\` has no such reading); and each line of that which has 8 or more characters and no spaces or other blank characters. It also hides a secret's parts, as [Give an agent step tools](../guides/agent-tools.md#4-read-what-was-recorded) lists them. In base64 and base64url, a value of 6 bytes or fewer that was encoded together with other text is hidden at some positions and not at others. It leaves alone what that page lists as left alone. With `SHOP_TOKEN=secret-value-123` and a function that throws `bad token ${config.token}`:

```text
Error loading extensions: Deployment manifest '/srv/shop/realm.yaml': constructing handlers.show (use: ./handlers.mjs#makeStrict) failed: bad token [REDACTED]
```

Such a message also hides the values of the environment, the value after a credential's name and a token after `Bearer ` or `Basic `, as a log does (added after version 0.47.1).

A declared secret of 1 to 3 characters cannot be hidden: Realm cannot tell it apart from ordinary text. When it reads the file, Realm says so on stderr, naming the file and each `config` key that refers to the secret, and goes on (added after version 0.47.1):

```text
[realm] Secret 'SHOP_PIN' (in /srv/shop/realm.yaml, at handlers.show.config.pin) is shorter than 4 characters, so realm cannot recognise it in printed text without hiding ordinary words. It shows wherever it appears outside a credential's name: in replies, logs, exports and Slack posts (after a name such as password=, a surface that hides every kind still hides it). Fix: give it a value of at least 4 characters. It is hidden again from the next load at which it is that long.
```

## `notifiers`

`notifiers` has one key, `slack_gate`. It needs `type: slack` and a `config` block with any of 9 keys:

| Key                       | Type            | Holds                                                                                                                                                                                                                                               |
| ------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhook_url`             | String          | A Slack incoming-webhook address. Realm posts each gate to it.                                                                                                                                                                                      |
| `bot_token`               | String          | The Slack app's bot token. Realm posts each gate with it.                                                                                                                                                                                           |
| `channel_id`              | String          | The channel the bot posts to.                                                                                                                                                                                                                       |
| `app_token`               | String          | The app-level token. With it, Realm reads replies over Socket Mode.                                                                                                                                                                                 |
| `signing_secret`          | String          | The app's signing secret. With it, Realm reads replies sent to `events_port`.                                                                                                                                                                       |
| `events_port`             | Integer         | 1 to 65535. The port Realm listens on for Slack's requests.                                                                                                                                                                                         |
| `reminder_interval_ms`    | Integer         | 1 or more. How long after the question is posted the one reminder of a gate with no `reminder_seconds` is posted. The default is 600000.                                                                                                            |
| `escalation_threshold_ms` | Integer         | 1 or more. How long after the question is posted an escalation is posted. The default is 1800000.                                                                                                                                                   |
| `answerers`               | List of strings | Slack member IDs (`U…` or `W…`, or the mention `<@U…>`) who may answer a question that names no one: no `owner` and no `answerers` of its own. An entry that is not a member ID is refused when `realm.yaml` is loaded. Added after version 0.49.0. |

`realm agent` uses these settings. `realm listen --send-reminders` reads `bot_token`, `channel_id`, `reminder_interval_ms` and `escalation_threshold_ms` (added after version 0.49.0). See [Answer gates from Slack](../guides/slack-gates.md).

| The block                                        | Message                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has `app_token` and no `bot_token`               | `notifiers.slack_gate: 'app_token' (Socket Mode) requires 'bot_token' — Socket Mode replies are posted via the bot token.`                                                                                                                                      |
| Has `signing_secret` and no `events_port`        | `notifiers.slack_gate: 'signing_secret' (Events API) requires 'events_port' — the events listener needs a port to bind.`                                                                                                                                        |
| Has `events_port` and no `signing_secret`        | `notifiers.slack_gate: 'events_port' requires 'signing_secret' — an events listener without request verification is not allowed.`                                                                                                                               |
| Has both `app_token` and `signing_secret`        | `notifiers.slack_gate: 'app_token' and 'signing_secret' are mutually exclusive — Socket Mode and the Events API are alternative reply channels; configure one.`                                                                                                 |
| Has `answerers` and does not read replies        | `notifiers.slack_gate: 'answerers' needs a notifier that reads replies ('bot_token' and 'channel_id', with 'app_token' or 'signing_secret'); without one no Slack reply is read, so the list can answer nothing. Add the reply settings or remove 'answerers'.` |
| Has an `answerers` entry that is not a member ID | `notifiers.slack_gate: 'answerers' entry '@ana' is not a Slack member ID (U… or W…, or its mention), so it would match no reply.`                                                                                                                               |
| Has another key                                  | `manifest/notifiers/slack_gate/config: unknown key 'channel'`                                                                                                                                                                                                   |
| Has a `type` other than `slack`                  | `manifest/notifiers/slack_gate/type: must be equal to constant`                                                                                                                                                                                                 |
| Sits beside another notifier                     | `manifest/notifiers: unknown key 'email_gate'`                                                                                                                                                                                                                  |
| Has `events_port` as a string                    | `manifest/notifiers/slack_gate/config/events_port: must be integer`                                                                                                                                                                                             |

A block with `bot_token` and no `channel_id`, and a block with an empty `config`, are accepted.

## `runner`

`runner` has five keys. `models`, `steps` and `vendors` say which model each agent step is sent to under `realm agent`, and who may receive the run's data. `cache` names the runner's file of prices. `wait_for_model` says how long a step waits for a model that doesn't answer.

### `models`

A shop wants the step that writes to the customer to run on OpenAI, and the step that sorts the e-mails on its own machine. The workflow stays as it is. Added after version 0.51.0:

```yaml
runner:
  models:
    claude-sonnet-4-6: openai:gpt-6.1
    claude-haiku-5-5: local_small
    local_small:
      provider: openai
      model: qwen3:8b
      address: http://localhost:11434/v1
```

The key of a line says what the line is:

| The key                                                                              | What stands under it                                                                                  |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| A model's id: `claude-sonnet-4-6`, or with its vendor, `anthropic:claude-sonnet-4-6` | The model that takes its place everywhere: an id, an id with its vendor, or a name.                   |
| A name, of letters and underscores only: `local_small`                               | A block that says what the name stands for. A step can also [name it](workflow/step-fields.md#model). |

- A line replaces the model of a step, the one under `defaults` and the one given with `--model`. It replaces once: the model it brings is not looked up again.
- An id without a vendor is replaced whoever's model it is. A line with the vendor replaces only that one, and wins over the other.
- An id that takes the place of another, and names no vendor, goes to the same vendor.
- The run's record keeps both: `realm run inspect` says `Model: gpt-6.1 (realm.yaml replaces the step's own claude-sonnet-4-6)`.
- With `--base-url`, a line for `openai:…` or `anthropic:…` doesn't touch an id that names no vendor: that is a model of the service at that address.

`realm agent` reads these lines when it starts and keeps to them for the whole drive. [`realm listen`](cli/realm-listen.md#when-realmyaml-decides-the-models) judges its workflows by them, and says at its start where each step goes. An assistant that works over MCP does the steps itself, so they change nothing there.

### A name with its own address and key

| Key        | Required | Holds                                                                                                                                                                                                                                                      |
| ---------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider` | Yes      | `openai` or `anthropic`: how the model is spoken to. With an `address`, nothing goes to that vendor.                                                                                                                                                       |
| `model`    | Yes      | The model's id, as the service names it.                                                                                                                                                                                                                   |
| `address`  | No       | Where requests go, `http` or `https`. Without it, to the vendor.                                                                                                                                                                                           |
| `key`      | No       | One secret, `${secret:NAME}`, and nothing else. It is looked for where [`secrets`](#secrets) says.                                                                                                                                                         |
| `effort`   | No       | How hard it is asked to think: `low`, `medium`, `high`, `xhigh` or `max`. It is what a step sends when this name took the place of the step's model, or when the step asks for this name and has no [`effort`](workflow/step-fields.md#effort) of its own. |

What a name is sent with depends on what it has of its own:

| It has       | Its requests go to                                                      | With                                                                                                                                  |
| ------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Neither      | The vendor, or the address in `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL` | What the environment says of the vendor: its key, and its workspace, organization, project and headers.                               |
| Only a `key` | The same                                                                | That key, and nothing else of the environment.                                                                                        |
| An `address` | That address                                                            | Its own `key`, or none. No `ANTHROPIC_…` or `OPENAI_…` variable goes there, and no login to Anthropic that is stored on the computer. |

The address must be the final one. When it answers that the service has moved, the step fails with that answer (`307 …`), and the customer's text is not sent on: write the new address. Realm doesn't ask such an address whether it has the model, and doesn't ask it to enforce [`structured_output: strict`](workflow/agent-step-controls.md#structured_output); the step's schema is still checked when the answer comes. What it costs is looked up by the model's id; a figure from the price list then says `list price, your endpoint may bill differently`.

A key that isn't set stops only a run that sends a step to that name, before anything is sent. Answering a question, `realm run inspect`, `realm serve` and `realm mcp` don't need it:

```text
Error: Step 'sort' uses 'local_small' of realm.yaml, and its key ${secret:SHOP_LLM_KEY} is not set. Searched sources (in precedence order): dotenv (/srv/shop/.env). Add it to your dotenv file, or declare 'env' in secrets.sources and export it. Nothing was started.
```

### `steps`

The shop likes the refund workflow as it is, but wants the answer to the customer from a better model. A line under `models` can't say that: it changes every step that asks for the same model. A line under `steps` is for one step of one workflow. Added after version 0.51.0:

```yaml
runner:
  models:
    claude-sonnet-4-6: openai:gpt-6.1
  steps:
    refund:
      answer: claude-sonnet-4-6
```

The step `answer` of the workflow whose `id` is `refund` runs on Claude Sonnet 4.6. Every other step that asks for Sonnet 4.6 goes to GPT-6.1.

- The value is a model's id, an id with its vendor, or a name defined under `models`. An id without a vendor goes to the vendor the run was started with.
- The line wins over the step's own `model`, over `--model` and over `defaults.model`. A line under `models` doesn't replace what it says.
- The step's name is the one in the version of the workflow that the run uses. After a rename, a run that began before it still needs the old line.
- A line for a step that the workflow doesn't have, or that asks no model, stops nothing. The line isn't used, and one sentence says so: `⚠ realm.yaml: runner.steps.refund.anwser is not used: this run has no step 'anwser'. Did you mean 'answer'?` `realm agent` prints it when it starts a run, `realm listen` at its start and at its daily check, and `realm workflow validate` when you check the file. A workflow's name that is close to this one's, and that no registered workflow has, is said by the first two.
- The run's record says it: `realm run inspect` prints `Model: claude-sonnet-4-6 (realm.yaml's line for this step; its own is claude-haiku-5-5)`.

To try another model for one run without changing this file, start it with [`--bind` or `--force-model`](../guides/realm-agent.md#try-another-model-for-one-run).

### `vendors`

A run may send data to:

- the vendor it was started with: `--provider`, or the one whose key is set;
- each vendor that a line under `models` sends to, or one under `steps` for the same workflow. Whoever wrote the line let it in. A name with its own address lets in only that address.

A workflow can't let a vendor in. A step that asks for another one is refused before anything is written or sent. To let one in for every workflow of the project, list it. Added after version 0.51.0:

```yaml
runner:
  vendors: [anthropic, openai]
```

Once `vendors` is written, only the vendors in it receive data, whatever `--provider` or a line under `models` or `steps` says. A name's own address is no vendor's, so it needs no place in the list. For one run, [`realm agent --allow-vendor`](cli/realm-agent.md#which-model) lets one more in.

### `cache`

`cache` has one key, `economics`: the file of prices the runner pays. Realm reads it to put a figure in US dollars on each model call a run made, when the run is read. The path is from the folder of `realm.yaml`, or a full path. See [Cache economics file](cache-economics.md) for its format. Added after version 0.47.0.

### `wait_for_model`

How long one step may wait for a model that is overloaded or does not answer. It is a whole number and `m` or `h`, from `1m` to `24h`. `0`, or no key, means that a step does not wait. Added after version 0.51.0.

Maria asks for her money back, and Anthropic is overloaded for forty minutes. Without the key, Realm sends the request three times in about a second and a half, then gives the step up, and somebody has to start the run again. With `wait_for_model: 1h`, `realm agent` and the runs `realm listen` starts wait and ask the same model again until it answers. Realm never goes to another model by itself.

Which failures are waited for, and when to use `retry` in its place, is in [Wait for an overloaded model](workflow/retry-and-timeouts.md#wait-for-an-overloaded-model).

### Refusals

| The block                                                | Message                                                                                                                                                                             |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has another key in `cache`                               | `manifest/runner/cache: unknown key 'foo'`                                                                                                                                          |
| Has another key                                          | `manifest/runner: unknown key 'concurrency'`                                                                                                                                        |
| Holds a secret reference elsewhere than in a `key`       | `runner.cache.economics: '${secret:X}' is not allowed here — secret references are legal only inside string values under 'config', and as the 'key' of a name under runner.models.` |
| Has a name with a model as text                          | `runner.models.small: a value of only letters and underscores is a name, and a name needs a block with 'provider' and 'model'. To replace a model, write its full id.`              |
| Has an id with a block, or with a value that is no model | `runner.models.claude-haiku-5-5 is a model's id, so its value is the model that takes its place, as text: an id, or a name. A name has only letters and underscores.`               |
| Sends to a name that isn't there                         | `runner.models.claude-haiku-5-5: no name 'local_smal' is defined under runner.models.`                                                                                              |
| Has another key under a name                             | `runner.models.local_small: unknown key 'timeout'.`                                                                                                                                 |
| Has another `provider`, or none                          | `runner.models.local_small.provider must be anthropic or openai: how the model is spoken to.`                                                                                       |
| Has no `model`                                           | `runner.models.local_small.model must be the model's id, written out.`                                                                                                              |
| Has an `address` that is no web address                  | `runner.models.local_small.address must be an http or https address, such as 'http://localhost:11434/v1'.`                                                                          |
| Has an `address` with a user name or a password          | `runner.models.local_small.address must not hold a user name or a password; a key goes in 'key'.`                                                                                   |
| Has a `key` that isn't one secret                        | `runner.models.local_small.key must be one secret and nothing else: ${secret:NAME}.`                                                                                                |
| Has another `effort`                                     | `runner.models.local_small.effort must be low, medium, high, xhigh or max (got "extreme").`                                                                                         |
| Sends to a vendor that `vendors` leaves out              | `runner.models.claude-sonnet-4-6 sends to openai, and runner.vendors lists only anthropic. Add openai to the list, or remove the line.`                                             |
| Has a workflow under `steps` without a block             | `runner.steps.refund must be a block: each step of the workflow by its name, with a model.`                                                                                         |
| Has a step under `steps` with a value that is no model   | `runner.steps.refund.answer must be the model the step is sent to, as text: an id, or a name.`                                                                                      |
| Has a step under `steps` with a name that isn't there    | `runner.steps.refund.answer: no name 'shop' is defined under runner.models.`                                                                                                        |
| Has an empty `vendors`                                   | `manifest/runner/vendors: must NOT have fewer than 1 items`                                                                                                                         |
| Has another value for `wait_for_model`                   | `runner.wait_for_model: must be a whole number and 'm' or 'h', from 1m to 24h (30m, 2h), or 0 to not wait.`                                                                         |

What `realm agent` refuses when it starts is in [its exit codes](cli/realm-agent.md#exit-codes).

Upgrade every realm that reads this folder before adding `runner:`, or `models`, `steps`, `vendors` or `wait_for_model` under it. Older realms refuse the key: version 0.51.0 says `manifest/runner: unknown key 'models'`.

## `disclosure`

`disclosure` has one key, `not_secret`: the names of environment variables whose values Realm shows. Realm replaces every other environment value of 8 or more characters with `[REDACTED]` in what an agent, a log, a broadcast or an export is shown. A name counts when every manifest a program has loaded lists it, and only while no other variable that is not listed holds the same value. `REALM_NOT_SECRET` names more, for a program with no manifest. Added after version 0.47.1.

```yaml
disclosure:
  not_secret: [APP_REGION, LOG_LEVEL]
```

| The block       | Message                                   |
| --------------- | ----------------------------------------- |
| Has another key | `manifest/disclosure: unknown key 'show'` |

Upgrade every realm that reads this folder before adding `disclosure:`. Older realms refuse the key.

## When changes take effect

Realm reads `realm.yaml` and the `dotenv` file each time a run starts. In one `realm mcp` process, with 3 runs of one workflow:

| Before the run                             | The handler's `config`                  |
| ------------------------------------------ | --------------------------------------- |
| Nothing                                    | `{"token":"tok_first"}`                 |
| `.env` changed to `SHOP_TOKEN=tok_rotated` | `{"token":"tok_rotated"}`               |
| `region: eu` added to the entry's `config` | `{"token":"tok_rotated","region":"eu"}` |

| You changed                                                                               | Reaches the next run of a running process                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `realm.yaml`                                                                              | Yes.                                                                                                                                                                                                                                                                                                                                                                               |
| The `dotenv` file, given as a path from the folder of `realm.yaml`, or the default `.env` | Yes.                                                                                                                                                                                                                                                                                                                                                                               |
| The `dotenv` file, given as a full path                                                   | No, until `realm.yaml` changes or the process is restarted.                                                                                                                                                                                                                                                                                                                        |
| A variable read through `env`                                                             | No. Restart the process.                                                                                                                                                                                                                                                                                                                                                           |
| A code file named by `use`                                                                | No. Restart the process.                                                                                                                                                                                                                                                                                                                                                           |
| The economics file named by `runner.cache.economics`                                      | The costs `realm mcp` and `realm serve` show: no, restart the process. Added after version 0.47.0. `auto`'s choice: yes. Each drive with Anthropic, or with OpenAI GPT-5.6 and later at OpenAI's own address, under `--prompt-cache auto`, in which a step without tools has a measured gap, reads the file when it starts; other drives read no file. Added after version 0.48.0. |

The full-path case was run: after `/var/abs.env` changed, the next run still received `tok_first`.

## What a run records

Each run records the path of the `realm.yaml` it used, a hash of the file's bytes, and the names of the secrets it referred to. Values are not recorded there (a value passed as a run's param is kept: see [Give an agent step tools](../guides/agent-tools.md#4-read-what-was-recorded)).

```json
{
  "manifest": {
    "path": "/srv/shop/realm.yaml",
    "content_hash": "39c37842415cda1977237058afd640076a8b8186acbc76245f5424957c1d7529"
  },
  "secret_names": ["OTHER_KEY", "SHOP_TOKEN"]
}
```

A run made after version 0.47.1 also records `secrets_block_hash`, a hash of the file's `secrets` block alone. For the file at the top of this page it is `f57efad2e80ef275ec3bbaf1b1b50421d8bb3273ca2a8cf47005e4166c701a07`.

These are in the run's record under `extension_identity`, and in its export. `realm run inspect` does not print them.

`realm run export` and `realm run inspect` read a run's declared secrets from the `realm.yaml` it recorded. They treat the file as unchanged for the run while it still refers to every secret the run recorded and, when the run recorded `secrets_block_hash`, its `secrets` block is the same. Adding `disclosure:`, a handler with a secret of its own, or any other edit keeps earlier runs exportable. Removing a secret a run referred to, or changing the `secrets` block, makes them read `partial`, and `realm run export` then refuses them unless it is given `--accept-partial-disclosure`. A run made by version 0.47.1 or earlier recorded no `secrets_block_hash`, so for it only the names are compared: a change to the `secrets` block alone is not noticed. Added after version 0.47.1. `realm run inspect <run-id> --check-drift` compares the hash with the file on disk:

| Changed since the run      | `--check-drift` prints                                                           |
| -------------------------- | -------------------------------------------------------------------------------- |
| Nothing                    | `manifest /srv/shop/realm.yaml: same`                                            |
| A value in `.env`          | `manifest /srv/shop/realm.yaml: same`                                            |
| `realm.yaml`               | `manifest /srv/shop/realm.yaml: DIFFERS (recorded 39c37842…, current c1e68fc2…)` |
| A code file named by `use` | `module /srv/shop/handlers.mjs: DIFFERS (recorded 1bce8906…, current 7c022774…)` |

The hashes are printed in full. A changed secret value is not drift. A changed reference is, because the reference is in the file.

## Who can change what

`realm.yaml` decides which address each adapter calls, which secret it sends, and which code is loaded. Write access to a project's folder is therefore the same as write access to its code. A webhook request or an assistant's tool call cannot change which `realm.yaml` is read: the folder comes from the registration or from `--project`.

## See also

- [Deploy a project](../guides/deploy.md)
- [Adapters](adapters.md) lists the settings of each built-in adapter.
- [Handlers](handlers.md) and [Project extensions](project-extensions.md)
- [Answer gates from Slack](../guides/slack-gates.md)
- [`realm mcp` and `realm serve`](cli/realm-mcp-and-serve.md) covers `--project`.
