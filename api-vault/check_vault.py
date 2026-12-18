#!/usr/bin/env python3
"""CI guard: ensure the API vault stays encrypted and consistent."""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VAULT = os.path.join(ROOT, "api-vault", "vault.json")
REGISTRY = os.path.join(ROOT, "api-vault", "registry.json")

errors = []

with open(VAULT) as f:
    vault = json.load(f)
with open(REGISTRY) as f:
    reg = json.load(f)

# 1. Vault must be encrypted (no plaintext "variables" key)
if "variables" in vault:
    errors.append("vault.json contains plaintext 'variables' — it must be encrypted")
for key in ("ciphertext", "nonce", "kdf_params"):
    if key not in vault:
        errors.append(f"vault.json missing '{key}'")

# 2. Registry env vars must be unique and non-empty
seen = set()
for api in reg.get("apis", []):
    for v in api.get("env_vars", []):
        if v in seen:
            errors.append(f"duplicate env var in registry: {v}")
        seen.add(v)

# 3. Scan tracked text files for obvious secret patterns
PATTERNS = [
    re.compile(r"ghp_[A-Za-z0-9]{30,}"),
    re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}"),
    re.compile(r"sk-admin-[A-Za-z0-9_-]{20,}"),
    re.compile(r"cfut_[A-Za-z0-9]{20,}"),
    re.compile(r"cfat_[A-Za-z0-9]{20,}"),
    re.compile(r"napi_[A-Za-z0-9]{20,}"),
    re.compile(r"rnd_[A-Za-z0-9]{20,}"),
    re.compile(r"vck_[A-Za-z0-9]{20,}"),
    # Resend keys are re_<id>_<secret>; require the underscore-separated shape and a
    # word boundary so identifiers like audit_failure_not_partially_committed do not match.
    re.compile(r"(?<![A-Za-z0-9_])re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}"),
    re.compile(r"ntn_[A-Za-z0-9]{20,}"),
    re.compile(r"fc-[a-f0-9]{20,}"),
    re.compile(r"mstrl_[A-Za-z0-9_]{20,}"),
    re.compile(r"tfp_[A-Za-z0-9_]{20,}"),
    re.compile(r"vidiq_[A-Za-z0-9]{20,}"),
    re.compile(r"spak_[A-Za-z0-9]{20,}"),
    re.compile(r"postgresql://[^\s\"']+:[^\s\"']+@"),
]
SKIP_DIRS = {".git", "node_modules", "dist", ".wrangler", ".data"}
for dirpath, dirnames, filenames in os.walk(ROOT):
    dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
    for fn in filenames:
        if fn.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip")):
            continue
        path = os.path.join(dirpath, fn)
        rel = os.path.relpath(path, ROOT)
        if rel.startswith("api-vault/vault.json"):
            continue
        try:
            with open(path, "r", errors="ignore") as f:
                text = f.read()
        except Exception:
            continue
        for pat in PATTERNS:
            if pat.search(text):
                errors.append(f"possible plaintext secret in {rel} (pattern {pat.pattern[:20]}...)")

if errors:
    print("API Vault Guard FAILED:")
    for e in errors:
        print(" -", e)
    sys.exit(1)

print(f"API Vault Guard OK — {len(reg.get('apis', []))} APIs, vault encrypted.")
