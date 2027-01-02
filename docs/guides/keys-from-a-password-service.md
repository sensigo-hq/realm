# Keep your keys in a password service

<!-- description: Start Realm so that its keys come from a password service such as SOPS, 1Password or Doppler, with no readable key file: a full example, a table of services, and what this does not protect. -->

Maria's shop pays refunds through its bank. Until now the bank's key stood in a file named `.env`, and anyone who could open that file could read it. In this guide the key moves into a password service. The service starts Realm and hands it the key. No file with a readable key is left in the project.

At the end you have a refund that is paid this way, a line for each common service, and a clear picture of what this protects and what it does not.

## How it works

Every service here does the same thing: it starts a program and gives it the keys as environment variables. So the command that starts Realm changes, and one line in `realm.yaml` tells Realm to look there. The workflow does not change.

## A full example with SOPS

[SOPS](https://getsops.io/) keeps keys in a file that is encrypted, and [age](https://age-encryption.org/) makes the one key that opens it. Both are free, and neither needs an account. Install [`sops`](https://github.com/getsops/sops/releases) and [`age`](https://github.com/FiloSottile/age/releases) first.

### 1. Make the key that opens the file

SOPS looks for it in a folder of your own account, outside the project. On Linux:

```bash
mkdir -p ~/.config/sops/age
age-keygen -o ~/.config/sops/age/keys.txt
```

On a Mac the file is `~/Library/Application Support/sops/age/keys.txt`: use that path in every command on this page.

Keep a copy of this file somewhere safe, apart from the project. Without it nobody can open your keys again.

### 2. Put the shop's keys in an encrypted file

In an empty folder, tell SOPS which key to use, then open a new file:

```bash
printf 'creation_rules:\n  - age: %s\n' "$(age-keygen -y ~/.config/sops/age/keys.txt)" > .sops.yaml
sops edit keys.env
```

Your editor opens with a few example lines. Replace them all with these two, save and close:

```text
PAY_KEY=bank-key-1234567890
SHOP_TOKEN=shop-token-123456
```

`PAY_KEY` is the bank's key. `SHOP_TOKEN` is what the web shop sends to show that a request is genuine. The values are encrypted in the file on the disk:

```bash
grep -oE '^(PAY_KEY|SHOP_TOKEN)=.{16}' keys.env
```

```text
PAY_KEY=ENC[AES256_GCM,d
SHOP_TOKEN=ENC[AES256_GCM,d
```

The names can be read, the values cannot. This file can go into version control.

### 3. Tell Realm to look in its environment

Create `package.json`, which marks the folder as a project:

```json
{ "private": true }
```

Create `realm.yaml`:

```yaml
version: 1
secrets:
  sources: [env]
handlers:
  pay:
    use: ./pay.mjs#pay
    config: { key: '${secret:PAY_KEY}' }
```

`${secret:PAY_KEY}` stands for the key. `sources: [env]` says where to find it: in the environment that the service fills. Without those two lines Realm looks only in the `.env` file beside `realm.yaml`, and starts nothing:

```text
Error loading extensions: Deployment manifest: 1 secret(s) unresolved:
  handlers.pay.config.key → ${secret:PAY_KEY}
Searched sources (in precedence order): dotenv (/srv/shop/.env).
Fix: add the missing name(s) to your dotenv file, or declare 'env' in secrets.sources and export them in the daemon's environment.
```

If your keys were in a `.env` until now, delete them there once this works. An address of a model provider moves with its key: when `ANTHROPIC_BASE_URL` or `OPENAI_BASE_URL` stays in the `.env`, Realm stops before anything is sent (added after version 0.51.0). See [Environment and files](../reference/environment-and-files.md#the-env-file-in-the-current-folder).

### 4. Write the step and the workflow

Create `pay.mjs`:

```javascript
export function pay({ id, config }) {
  return {
    id,
    async execute(inputs) {
      // A real shop calls its bank here, with config.key.
      return { data: { paid_eur: inputs.params.eur, had_key: config.key.length > 0 } };
    },
  };
}
```

Create `refunds/workflow.yaml`:

```yaml
id: refunds
name: Refunds
version: 1

params_schema:
  type: object
  required: [eur]
  properties:
    eur: { type: number }

trigger:
  type: webhook
  path: /refunds
  auth: { mode: shared_secret, header: X-Shop-Token, secret_from: SHOP_TOKEN }
  dedup: { id_from: body.id }
  params_map: { eur: body.eur }

steps:
  pay:
    description: Pay the customer back.
    execution: auto
    handler: pay
    input_map:
      eur: run.params.eur
```

### 5. Pay a refund

```bash
sops exec-env keys.env "realm agent --workflow refunds/workflow.yaml --params '{\"eur\":40}'"
```

SOPS opens the file, starts Realm with the keys, and the run ends:

```text
Realm Agent — Refunds v1
Run ID: 85604aa4-7f5f-4d2d-8af0-b3b9fe463a40

→ [auto] pay
  ✓ → completed

Run complete: 85604aa4-7f5f-4d2d-8af0-b3b9fe463a40
```

This workflow calls no model. Up to version 0.51.0 `realm agent` and `realm listen` ask for a model provider's key and a model all the same: add `ANTHROPIC_API_KEY` to `keys.env`, and `--provider anthropic --model claude-sonnet-5-5` to the command.

### 6. Take requests

The same for a server that waits for the web shop:

```bash
sops exec-env --same-process keys.env 'exec realm listen refunds --port 3000'
```

```text
listen: mounted {"workflow":"refunds","path":"/refunds","mode":"shared_secret"}
realm listen on 127.0.0.1:3000 — 1 workflow(s) mounted
```

From another terminal, send what the web shop would send:

```bash
curl -X POST http://127.0.0.1:3000/refunds \
  -H 'Content-Type: application/json' \
  -H 'X-Shop-Token: shop-token-123456' \
  -d '{"id":"refund-1","eur":40}'
```

```text
{"run_id":"f390938d-1cc6-4452-9884-8126e4343dd2","status":"accepted"}
```

Keep both `--same-process` and `exec` in that line. With them, Realm takes the place of SOPS, and stopping the program stops Realm. Without them, Ctrl+C still stops both, but `kill` or a service manager that signals only the program it started stops SOPS alone: `realm listen` stays behind and goes on paying refunds.

### Commands that need the keys too

`realm run respond`, which answers a question that a run is waiting on, loads the project as well. Start it the same way, or it ends with the error in [step 3](#3-tell-realm-to-look-in-its-environment):

```bash
sops exec-env keys.env 'realm run respond <run-id> --gate <gate-id> --choice approve'
```

`realm run list` needs no keys. `realm run inspect` works without them too, but then shows each stored value only as its type and size: start it the same way to read the values. SOPS passes on Realm's exit code, so a script can still tell whether a command worked. A key that Realm took from `${secret:…}` is still printed as `[REDACTED]` when your code prints it.

## Other services

We have run the lines for SOPS and pass. The others are from each service's own documentation, and we haven't run them.

These start Realm for you:

| Service                                                                                                           | Command                                                                               |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [1Password](https://www.1password.dev/cli/reference/commands/run)                                                 | `export PAY_KEY="op://Shop/bank/key"`, then `op run -- realm listen refunds`          |
| [Bitwarden Secrets Manager](https://bitwarden.com/help/secrets-manager-cli/)                                      | `bws run --project-id <project-id> -- 'realm listen refunds'`                         |
| [Doppler](https://docs.doppler.com/docs/cli)                                                                      | `doppler run -- realm listen refunds`                                                 |
| [Infisical](https://infisical.com/docs/cli/reference#secrets-manager-run)                                         | `infisical secrets-manager run --env=prod -- realm listen refunds`                    |
| [HashiCorp Vault](https://developer.hashicorp.com/vault/docs/agent-and-proxy/agent/process-supervisor), its Agent | `vault agent -config=agent.hcl`, with an `env_template "PAY_KEY"` and an `exec` block |

- **1Password:** the `op://…` line names the vault, the item and the field, and is not a secret itself. `op run` also hides the keys in what Realm prints. `--no-masking` turns that off.
- **Vault:** start the [Agent](https://developer.hashicorp.com/vault/docs/agent-and-proxy/agent) with a file that says which secrets to fetch. The program stands in the file's `exec` block, with its full path: `command = ["/usr/local/bin/realm", "listen", "refunds"]`. `/usr/local/bin` stands for the folder that `which realm` prints.

Before you use one of these on a server, stop it once the way your service manager does, and check that no `realm listen` stays behind. With SOPS that happened ([step 6](#6-take-requests)). This prints a number when one is still running, and nothing when all have stopped:

```bash
pgrep -f 'realm listen'
```

### Services that only print a password

[`pass`](https://www.passwordstore.org/) prints one password at a time. Take each key first, then start Realm:

```bash
(PAY_KEY="$(pass show shop/bank)" && SHOP_TOKEN="$(pass show shop/token)" && export PAY_KEY SHOP_TOKEN && exec realm listen refunds)
```

When a name is not there, or the store stays locked, Realm is not started:

```text
Error: shop/bnk is not in the password store.
```

Do not shorten this to `PAY_KEY="$(pass show shop/bank)" realm listen refunds`. With that line Realm starts even when `pass` fails. It warns that the key is shorter than 4 characters, takes requests all the same, and pays with an empty key.

The parentheses keep the keys out of your terminal once Realm has stopped. In a script that a service manager starts, leave them out: with them, stopping the script leaves `realm listen` running.

These work the same way. Put the command where `pass show shop/bank` stands:

| Service                                                                                                      | Command                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| [Bitwarden's password manager](https://bitwarden.com/help/cli/)                                              | `bw get password bank`, after `bw unlock`                                                 |
| [macOS keychain](https://keith.github.io/xcode-man-pages/security.1.html)                                    | `security find-generic-password -s bank -w`                                               |
| [Linux password store](https://github.com/GNOME/libsecret/blob/0.21.7/docs/man/secret-tool.xml)              | `secret-tool lookup shop bank`                                                            |
| [AWS Secrets Manager](https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/get-secret-value.html) | `aws secretsmanager get-secret-value --secret-id bank --query SecretString --output text` |
| [Google Cloud Secret Manager](https://docs.cloud.google.com/secret-manager/docs/access-secret-version)       | `gcloud secrets versions access latest --secret=bank`                                     |
| [Azure Key Vault](https://learn.microsoft.com/en-us/cli/azure/keyvault/secret)                               | `az keyvault secret show --name bank --vault-name shop --query value --output tsv`        |

## What this does not protect

The keys are no longer in a file that somebody can copy by accident. Once Realm runs, it has them:

- **Every project that this Realm runs gets every key it was started with.** `realm listen` hands them to the agent it starts for each run, and that agent to any program your own code starts. A [tool server](agent-tools.md) of an agent step gets only the keys that its `env` lists.
- **So run one Realm for each shop,** started with only that shop's keys. Then a mistake in one shop's workflow cannot use the other shop's bank.
- **Anything that runs under your account can ask the service too,** while it is unlocked. With SOPS that is always so: the file from [step 1](#1-make-the-key-that-opens-the-file) is readable by every program you start.

## When a key changes

Realm takes the keys once, when it starts. After you change one in the service, `realm listen` pays with the old key until you start it again.

Three services can restart it themselves when a key changes, by their own documentation: [Doppler](https://docs.doppler.com/docs/automatic-restart) with `doppler run --watch` (its Team and Enterprise plans), [Infisical](https://infisical.com/docs/cli/reference#secrets-manager-run) with `--watch`, which it means for local development, and Vault's Agent, unless you turn it off.

## On a server

On a server nobody is there to unlock anything. The services have a token for machines instead:

| Service                                                                        | The token                                                   |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| [1Password](https://www.1password.dev/service-accounts/use-with-1password-cli) | A service account, in `OP_SERVICE_ACCOUNT_TOKEN`            |
| [Bitwarden Secrets Manager](https://bitwarden.com/help/access-tokens/)         | An access token, in `BWS_ACCESS_TOKEN`                      |
| [Doppler](https://docs.doppler.com/docs/service-tokens)                        | A service token, in `DOPPLER_TOKEN`                         |
| [Infisical](https://infisical.com/docs/cli/reference#secrets-manager-run)      | A machine identity's access token, in `INFISICAL_TOKEN`     |
| SOPS                                                                           | The file from [step 1](#1-make-the-key-that-opens-the-file) |

That one token then stands in the server's settings, where the keys stood before, and whoever reads it can fetch the keys. It is still better than the keys themselves: it opens only what you allowed it, and you can take it back in one place. SOPS has nothing to take back: if its file was copied, make a new one, encrypt `keys.env` for it, and ask the bank for a new key. Let a token read only this shop's keys, and let only the user that runs Realm read the settings file.

## The master key

Realm's own master key, which seals the keys of [signed callbacks](../reference/cli/realm-callback.md), has its own setting. `REALM_ENCRYPTION_KEY_COMMAND` names a command that prints it, so it can come from the same service. See [The command source](../reference/cli/realm-callback.md#the-command-source).

## See also

- [Deploy a project](deploy.md)
- [`secrets` in `realm.yaml`](../reference/deployment-manifest.md#secrets)
- [Start runs from webhooks](webhooks.md)
- [Environment variables and files](../reference/environment-and-files.md)
