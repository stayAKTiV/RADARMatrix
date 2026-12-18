#!/usr/bin/env python3
"""
RADARMatrix API Vault — PIN-gated secret environment.

The vault file (api-vault/vault.json) is encrypted with a key derived from the
vault PIN (Argon2id -> XSalsa20-Poly1305). Nothing in this repository contains
a plaintext secret. Anyone (human or AI agent) who is given the PIN can unlock
the vault, read the API values, and add or update variables.

Usage:
  python3 api-vault/vault.py list
  python3 api-vault/vault.py unlock --pin <PIN> --out .env
  python3 api-vault/vault.py get GITHUB_API_TOKEN --pin <PIN>
  python3 api-vault/vault.py set NEW_VAR=value --pin <PIN>
  python3 api-vault/vault.py add-api --pin <PIN> --id my-api --name "My API" \
      --base-url https://api.example.com --auth-type bearer \
      --env-vars MY_API_KEY --docs-url https://docs.example.com
  python3 api-vault/vault.py rotate-pin --pin <OLD> --new-pin <NEW>

The PIN can also be supplied via the VAULT_PIN environment variable.
"""
import argparse
import base64
import datetime
import json
import os
import sys

try:
    from nacl import pwhash, secret, utils
except ImportError:
    sys.exit("Missing dependency. Run: pip install pynacl")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VAULT_PATH = os.path.join(ROOT, "api-vault", "vault.json")
REGISTRY_PATH = os.path.join(ROOT, "api-vault", "registry.json")


def _now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _derive_key(pin, salt, opslimit, memlimit):
    return pwhash.argon2id.kdf(
        secret.SecretBox.KEY_SIZE, pin.encode(), salt, opslimit=opslimit, memlimit=memlimit
    )


def load_vault():
    with open(VAULT_PATH) as f:
        return json.load(f)


def decrypt(vault, pin):
    p = vault["kdf_params"]
    salt = base64.b64decode(p["salt"])
    key = _derive_key(pin, salt, p["opslimit"], p["memlimit"])
    box = secret.SecretBox(key)
    nonce = base64.b64decode(vault["nonce"])
    ct = base64.b64decode(vault["ciphertext"])
    try:
        plain = box.decrypt(ct, nonce)
    except Exception:
        sys.exit("ERROR: wrong PIN (decryption failed).")
    return json.loads(plain.decode())


def encrypt(data, pin):
    salt = utils.random(pwhash.argon2id.SALTBYTES)
    key = _derive_key(
        pin, salt, pwhash.argon2id.OPSLIMIT_MODERATE, pwhash.argon2id.MEMLIMIT_MODERATE
    )
    box = secret.SecretBox(key)
    nonce = utils.random(secret.SecretBox.NONCE_SIZE)
    ct = box.encrypt(json.dumps(data, sort_keys=True).encode(), nonce).ciphertext
    return {
        "version": 1,
        "kdf": "argon2id",
        "kdf_params": {
            "opslimit": pwhash.argon2id.OPSLIMIT_MODERATE,
            "memlimit": pwhash.argon2id.MEMLIMIT_MODERATE,
            "salt": base64.b64encode(salt).decode(),
        },
        "cipher": "xsalsa20-poly1305",
        "nonce": base64.b64encode(nonce).decode(),
        "ciphertext": base64.b64encode(ct).decode(),
        "created_at": _now(),
        "updated_at": _now(),
        "variable_count": len(data.get("variables", {})),
    }


def save_vault(vault):
    with open(VAULT_PATH, "w") as f:
        json.dump(vault, f, indent=2)
        f.write("\n")


def get_pin(args):
    pin = getattr(args, "pin", None) or os.environ.get("VAULT_PIN")
    if not pin:
        sys.exit("ERROR: provide --pin <PIN> or set VAULT_PIN.")
    return pin


def cmd_list(_args):
    with open(REGISTRY_PATH) as f:
        reg = json.load(f)
    print(f"API registry v{reg['version']} (updated {reg['updated_at']}) — {len(reg['apis'])} APIs\n")
    for a in reg["apis"]:
        print(f"- {a['name']}  [{a['id']}]")
        print(f"    base_url : {a.get('base_url') or '-'}")
        print(f"    auth     : {a.get('auth_type') or '-'}")
        print(f"    env vars : {', '.join(a.get('env_vars', []))}")
        print(f"    docs     : {a.get('docs_url') or '-'}")
        if a.get("notes"):
            print(f"    notes    : {a['notes']}")
    print("\nSecret values are encrypted in api-vault/vault.json. Unlock with the vault PIN.")


def cmd_unlock(args):
    pin = get_pin(args)
    data = decrypt(load_vault(), pin)
    variables = data["variables"]
    if args.out:
        with open(args.out, "w") as f:
            for k in sorted(variables):
                f.write(f"{k}={variables[k]}\n")
        os.chmod(args.out, 0o600)
        print(f"Wrote {len(variables)} variables to {args.out} (mode 600).")
    else:
        for k in sorted(variables):
            print(f"{k}={variables[k]}")


def cmd_get(args):
    pin = get_pin(args)
    variables = decrypt(load_vault(), pin)["variables"]
    if args.name not in variables:
        sys.exit(f"ERROR: no such variable: {args.name}")
    print(variables[args.name])


def cmd_set(args):
    pin = get_pin(args)
    vault = load_vault()
    data = decrypt(vault, pin)
    variables = data["variables"]
    for pair in args.pairs:
        if "=" not in pair:
            sys.exit(f"ERROR: expected NAME=value, got: {pair}")
        k, v = pair.split("=", 1)
        variables[k.strip()] = v
        print(f"set {k.strip()}")
    data["updated_at"] = _now()
    save_vault(encrypt(data, pin))
    print(f"Vault updated ({len(variables)} variables).")


def cmd_add_api(args):
    pin = get_pin(args)
    vault = load_vault()
    data = decrypt(vault, pin)
    variables = data["variables"]
    with open(REGISTRY_PATH) as f:
        reg = json.load(f)
    if any(a["id"] == args.id for a in reg["apis"]):
        sys.exit(f"ERROR: API id already exists: {args.id}")
    env_vars = [v.strip() for v in args.env_vars.split(",") if v.strip()]
    for pair in args.secret or []:
        if "=" not in pair:
            sys.exit(f"ERROR: expected NAME=value, got: {pair}")
        k, v = pair.split("=", 1)
        variables[k.strip()] = v
    reg["apis"].append(
        {
            "id": args.id,
            "name": args.name,
            "base_url": args.base_url or "",
            "auth_type": args.auth_type or "",
            "env_vars": env_vars,
            "docs_url": args.docs_url or "",
            "notes": args.notes or "",
        }
    )
    reg["updated_at"] = _now()
    with open(REGISTRY_PATH, "w") as f:
        json.dump(reg, f, indent=2)
        f.write("\n")
    data["updated_at"] = _now()
    save_vault(encrypt(data, pin))
    print(f"Added API '{args.name}' ({args.id}) with vars: {', '.join(env_vars)}")


def cmd_rotate_pin(args):
    old = args.pin or os.environ.get("VAULT_PIN")
    if not old or not args.new_pin:
        sys.exit("ERROR: provide --pin <OLD> and --new-pin <NEW>.")
    data = decrypt(load_vault(), old)
    save_vault(encrypt(data, args.new_pin))
    print("PIN rotated. Old PIN no longer works.")


def main():
    p = argparse.ArgumentParser(description="RADARMatrix API Vault")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("list", help="list APIs from the public registry").set_defaults(func=cmd_list)

    u = sub.add_parser("unlock", help="decrypt the vault")
    u.add_argument("--pin")
    u.add_argument("--out", help="write NAME=value lines to this file")
    u.set_defaults(func=cmd_unlock)

    g = sub.add_parser("get", help="print one variable")
    g.add_argument("name")
    g.add_argument("--pin")
    g.set_defaults(func=cmd_get)

    s = sub.add_parser("set", help="set/update variables (NAME=value ...)")
    s.add_argument("pairs", nargs="+")
    s.add_argument("--pin")
    s.set_defaults(func=cmd_set)

    a = sub.add_parser("add-api", help="register a new API and optionally store its secrets")
    a.add_argument("--pin")
    a.add_argument("--id", required=True)
    a.add_argument("--name", required=True)
    a.add_argument("--base-url", default="")
    a.add_argument("--auth-type", default="")
    a.add_argument("--env-vars", required=True, help="comma-separated variable names")
    a.add_argument("--docs-url", default="")
    a.add_argument("--notes", default="")
    a.add_argument("--secret", action="append", help="NAME=value (repeatable)")
    a.set_defaults(func=cmd_add_api)

    r = sub.add_parser("rotate-pin", help="re-encrypt the vault with a new PIN")
    r.add_argument("--pin")
    r.add_argument("--new-pin", required=True)
    r.set_defaults(func=cmd_rotate_pin)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
