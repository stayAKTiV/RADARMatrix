# RADARMatrix API Vault

A **secret, generic API environment** for RADARMatrix. It stores every API
credential in one encrypted file and exposes only *metadata* (names, base URLs,
auth types, env var names, docs links) in plain text.

- **No secret is ever committed in plain text.** `api-vault/vault.json` is
  encrypted with a key derived from the vault **PIN** (Argon2id → XSalsa20-Poly1305).
- **PIN-gated access.** Give the PIN to any agent you choose; with it the agent
  can decrypt the vault, read the APIs, and use them.
- **Easy to extend.** Add a new API or token with one command; the registry and
  the encrypted vault are updated together.

## Files

| File | Contains | Secret? |
|---|---|---|
| `api-vault/registry.json` | API registry: name, base URL, auth type, env var names, docs link | No |
| `api-vault/.env.example` | Variable names only (no values) | No |
| `api-vault/vault.json` | Encrypted secret values (PIN required) | Encrypted |
| `api-vault/vault.py` | CLI to list / unlock / get / set / add-api / rotate-pin | No |

## Quick start (agent or human)

```bash
pip install pynacl

# 1. See what APIs exist (no PIN needed)
python3 api-vault/vault.py list

# 2. Unlock with the PIN you were given -> writes a local .env (gitignored)
python3 api-vault/vault.py unlock --pin <PIN> --out .env

# 3. Read a single value
python3 api-vault/vault.py get GITHUB_API_TOKEN --pin <PIN>
```

The PIN can also be passed via the `VAULT_PIN` environment variable.

## Add a new API / token

```bash
# Add a new API and store its secret(s) in one step
python3 api-vault/vault.py add-api --pin <PIN> \
  --id my-new-api --name "My New API" \
  --base-url https://api.example.com --auth-type bearer \
  --env-vars MY_NEW_API_KEY --docs-url https://docs.example.com \
  --secret MY_NEW_API_KEY=sk-xxxx

# Or just add/update a variable on an existing API
python3 api-vault/vault.py set MY_NEW_API_KEY=sk-xxxx --pin <PIN>
```

Then commit the updated `registry.json`, `.env.example` and `vault.json`
(the vault stays encrypted).

## Rotate the PIN

```bash
python3 api-vault/vault.py rotate-pin --pin <OLD> --new-pin <NEW>
```

## Security notes

- The PIN is the only key. Anyone with the PIN can decrypt the vault — share it
  only with agents you trust, and rotate it if it leaks.
- Never commit a decrypted `.env` (it is gitignored).
- `vault.json` is safe to commit: it is ciphertext.
