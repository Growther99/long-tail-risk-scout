#!/usr/bin/env python3
"""Smoke-test the stored Groq key (custom.groq, Secure Vault).

Resolves the key into a short-lived surrogate via dynamic_credentials and
calls https://api.groq.com/openai/v1/chat/completions with a tiny prompt.
Prints ONLY the reply text, the model used, latency, and usage tokens —
never the key or surrogate.
Run:  python3 scripts/test-groq.py
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import dynamic_credential_entry

MODELS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]


def call_groq(api_key: str, model: str):
    body = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with exactly the word OK."}],
            # gpt-oss is a reasoning model: it spends tokens on a `reasoning`
            # field before emitting content, so a tiny budget (e.g. 10)
            # ends on `length` with empty content. 256 is still tiny
            # for a smoke test but leaves room for the answer.
            "max_tokens": 256,
            "temperature": 0,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        "https://api.groq.com/openai/v1/chat/completions",
        data=body,
        headers={
            "Authorization": "Bearer " + api_key,
            "Content-Type": "application/json",
            # Cloudflare in front of api.groq.com returns 1010 for the
            # default urllib UA; a browser-like UA passes through.
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        },
        method="POST",
    )
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", "replace")[:500]
        return None, e.code, err_body, time.monotonic() - started
    except Exception as e:  # network / proxy error
        return None, None, f"{type(e).__name__}: {e}", time.monotonic() - started
    return payload, 200, "", time.monotonic() - started


def main() -> int:
    entry = dynamic_credential_entry("custom.groq", "access_token")
    surrogate = str(entry["surrogate"]).strip()
    if not surrogate.startswith("hsurr:"):
        print("FAIL: Groq surrogate did not resolve (expected hsurr:...)")
        return 1
    os.environ["GROQ_API_KEY"] = surrogate

    for model in MODELS:
        payload, status, err, latency = call_groq(surrogate, model)
        if payload is None:
            print(f"model={model} status={status} latency={latency:.2f}s")
            print(f"error: {err}")
            continue
        choice = (payload.get("choices") or [{}])[0]
        reply = (choice.get("message") or {}).get("content", "").strip()
        usage = payload.get("usage") or {}
        print(f"OK model={payload.get('model', model)} latency={latency:.2f}s")
        print(f"reply: {reply}")
        print(
            "usage: prompt_tokens={} completion_tokens={} total_tokens={}".format(
                usage.get("prompt_tokens"), usage.get("completion_tokens"), usage.get("total_tokens")
            )
        )
        return 0

    print("FAIL: all Groq models failed")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
