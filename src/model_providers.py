"""
Reserve models outside Gemini (Version 3.37), after Gemini's own three
(main, light, third) are spent or overloaded.

Version 3.38: first Cloudflare Workers AI through the app's own Worker
(POST /api/ingest/ai with the service token the jobs already have:
HOTMONITOR_URL and CF_ACCESS_CLIENT_*). Free up to 10,000 Neurons a day; the
Worker stops below that (AI_DAILY_NEURONS) and answers 429, and the chain
goes on. Llama 3.3 70B there takes about 24,000 tokens, so
CLOUDFLARE_MAX_INPUT_TOKENS keeps a larger prompt from being sent.

Then Mistral, when MISTRAL_API_KEY is set (its API has no free plan for
private accounts since autumn 2026), then GitHub Models when GITHUB_MODELS_TOKEN is set (off in the
workflows since 14 Nov 2026: models.github.ai answered plain "OK", no JSON). Both speak the
OpenAI chat-completions format. A model is named "mistral:<id>" or
"github:<id>" wherever common.ask_model takes a model name.

GitHub Models' free use caps the size of one request (GITHUB_MAX_INPUT_TOKENS,
estimated from the prompt's length): a prompt over it is not sent, and the
chain goes on, so the morning sweep never goes there - the smaller work
(thread checks, translations, the index rescore) does.

    python3 src/model_providers.py check   # one tiny call each, printing the limits the providers report
"""
import json
import re
import os
import sys
import time
from pathlib import Path

MISTRAL_URL = "https://api.mistral.ai/v1/chat/completions"
GITHUB_URL = "https://models.github.ai/inference/chat/completions"
MISTRAL_MODEL = os.environ.get("MISTRAL_MODEL") or "mistral-large-latest"
GITHUB_MODEL = os.environ.get("GITHUB_MODEL") or "openai/gpt-4.1-mini"
CLOUDFLARE_MODEL = os.environ.get("CLOUDFLARE_AI_MODEL") or "llama-3.3-70b"   # a label; the Worker picks the model
CLOUDFLARE_MAX_INPUT_TOKENS = int(os.environ.get("CLOUDFLARE_MAX_INPUT_TOKENS") or 20000)
GITHUB_MAX_INPUT_TOKENS = int(os.environ.get("GITHUB_MAX_INPUT_TOKENS") or 7000)
CHARS_PER_TOKEN = 3.5          # a rough estimate for mixed English and Swedish
TIMEOUT = 300
RETRIES = 3                    # on 5xx and on 429 with a short Retry-After


class ProviderUnavailable(Exception):
    """Not configured, over its limits, too large a prompt, or down."""


def _cloudflare():
    """(url, client id, secret) for the app's Worker, or None."""
    url = (os.environ.get("HOTMONITOR_URL") or "").rstrip("/")
    cid, secret = os.environ.get("CF_ACCESS_CLIENT_ID"), os.environ.get("CF_ACCESS_CLIENT_SECRET")
    return (url, cid, secret) if url and cid and secret else None


def _key(provider: str):
    if provider == "cloudflare":
        return _cloudflare()
    if provider == "mistral":
        return os.environ.get("MISTRAL_API_KEY")
    if provider == "github":
        # Only the explicit GITHUB_MODELS_TOKEN: GitHub Models is off in the
        # workflows since 14 Nov 2026, and a stray GITHUB_TOKEN must not switch it on.
        return os.environ.get("GITHUB_MODELS_TOKEN")
    return None


def configured() -> list:
    """The reserve model names this run can use, in order of the chain."""
    out = []
    if _key("cloudflare") and os.environ.get("CLOUDFLARE_AI", "1") != "0":
        out.append(f"cloudflare:{CLOUDFLARE_MODEL}")
    if _key("mistral"):
        out.append(f"mistral:{MISTRAL_MODEL}")
    if _key("github"):
        out.append(f"github:{GITHUB_MODEL}")
    return out


def is_external(name: str) -> bool:
    return bool(name) and name.split(":", 1)[0] in ("cloudflare", "mistral", "github") and ":" in name


def estimate_tokens(*texts) -> int:
    return int(sum(len(t or "") for t in texts) / CHARS_PER_TOKEN)


def ask(name: str, prompt: str, system: str = None, max_tokens: int = 2000, want_json: bool = False):
    """(text, headers) from a reserve model named "<provider>:<model id>"."""
    import httpx
    provider, _, model = name.partition(":")
    key = _key(provider)
    if not key:
        raise ProviderUnavailable(f"{provider}: no key")
    if provider == "cloudflare":
        return _ask_cloudflare(name, prompt, system, max_tokens, want_json)
    if provider == "github":
        need = estimate_tokens(prompt, system)
        if need > GITHUB_MAX_INPUT_TOKENS:
            raise ProviderUnavailable(f"github: prompt about {need} tokens, over the free limit of {GITHUB_MAX_INPUT_TOKENS}")
        max_tokens = min(max_tokens, 4000)
    url = MISTRAL_URL if provider == "mistral" else GITHUB_URL
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json", "Accept": "application/json"}
    if provider == "github":
        headers["Accept"] = "application/vnd.github+json"
        headers["X-GitHub-Api-Version"] = "2022-11-28"
    messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
    body = {"model": model, "messages": messages, "max_tokens": max_tokens, "temperature": 0.2}
    if want_json:
        body["response_format"] = {"type": "json_object"}
    for attempt in range(RETRIES + 1):
        try:
            r = httpx.post(url, headers=headers, json=body, timeout=TIMEOUT, follow_redirects=False)
        except httpx.TransportError as e:
            if attempt == RETRIES:
                raise ProviderUnavailable(f"{provider}: {type(e).__name__}: {e}") from e
            time.sleep(10 * (attempt + 1))
            continue
        if r.status_code == 200:
            try:
                data = r.json()
            except ValueError:
                raise ProviderUnavailable(f"{provider} 200 but not JSON ({r.headers.get('content-type')}, "
                                          f"{len(r.content)} bytes, url {r.url}): {r.text[:300]!r}")
            choice = (data.get("choices") or [{}])[0]
            if choice.get("finish_reason") == "length":
                print(f"  ! {name} hit max_tokens={max_tokens} - output is truncated")
            return (choice.get("message") or {}).get("content") or "", dict(r.headers)
        wait = r.headers.get("retry-after")
        short = wait is not None and wait.isdigit() and int(wait) <= 60
        if attempt < RETRIES and (r.status_code >= 500 or (r.status_code == 429 and short)):
            time.sleep(int(wait) if short else 15 * (attempt + 1))
            continue
        raise ProviderUnavailable(f"{provider} {r.status_code}: {r.text[:200]}")
    raise ProviderUnavailable(f"{provider}: no answer")


def _ask_cloudflare(name, prompt, system, max_tokens, want_json):
    import httpx
    need = estimate_tokens(prompt, system)
    if need > CLOUDFLARE_MAX_INPUT_TOKENS:
        raise ProviderUnavailable(f"cloudflare: prompt about {need} tokens, over {CLOUDFLARE_MAX_INPUT_TOKENS}")
    url, cid, secret = _cloudflare()
    messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
    body = {"messages": messages, "max_tokens": min(max_tokens, 4000), "json": bool(want_json)}
    headers = {"CF-Access-Client-Id": cid, "CF-Access-Client-Secret": secret,
               "Content-Type": "application/json", "User-Agent": "hotmonitor-mac/1"}
    for attempt in range(RETRIES + 1):
        try:
            r = httpx.post(url + "/api/ingest/ai", headers=headers, json=body, timeout=TIMEOUT)
        except httpx.TransportError as e:
            if attempt == RETRIES:
                raise ProviderUnavailable(f"cloudflare: {type(e).__name__}: {e}") from e
            time.sleep(10 * (attempt + 1))
            continue
        if r.status_code == 200:
            try:
                data = r.json()
            except ValueError:
                raise ProviderUnavailable(f"cloudflare 200 but not JSON: {r.text[:200]!r}")
            info = {"neurons": data.get("neurons"), "neurons_today": data.get("neurons_today"),
                    "cap": data.get("cap"), "model": data.get("model")}
            return data.get("text") or "", info
        if attempt < RETRIES and r.status_code >= 500 and r.status_code != 502:
            time.sleep(15 * (attempt + 1))
            continue
        raise ProviderUnavailable(f"cloudflare {r.status_code}: {r.text[:200]}")
    raise ProviderUnavailable("cloudflare: no answer")


def check():
    """One tiny call to each configured reserve model; prints the answer and
    the rate-limit headers, saving nothing."""
    names = configured()
    if not names:
        print("  No reserve model configured (HOTMONITOR_URL + CF_ACCESS_CLIENT_*, MISTRAL_API_KEY, GITHUB_MODELS_TOKEN)")
    for name in names:
        t = time.time()
        try:
            text, headers = ask(name, 'Svara med JSON {"ok": true, "sprak": "svenska"} och inget annat.',
                                max_tokens=50, want_json=True)
            limits = {k: v for k, v in headers.items() if "ratelimit" in k.lower() or k.lower() == "retry-after"
                      or k in ("neurons", "neurons_today", "cap", "model")}
            print(f"  {name}: {time.time() - t:.1f}s  {text.strip()[:80]}")
            print(f"    limits: {json.dumps(limits) if limits else '(none reported)'}")
        except Exception as e:
            print(f"  {name}: ! {str(e)[:300]}")


def check_gemini():
    """Version 3.58: what else the Gemini key can run, and one tiny call to
    each Gemma model and the newest non-preview models (saves nothing)."""
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import common
        client = common.get_client()
        names = sorted(m.name.removeprefix("models/") for m in client.models.list())
    except Exception as e:
        print(f"  Gemini model list: ! {str(e)[:200]}")
        return
    text = [n for n in names if not re.search(r"embed|tts|image|audio|live|veo|imagen|aqa|robotics|computer", n)]
    print("  Gemini models on this key:", ", ".join(text))
    try_these = [n for n in text if n.startswith("gemma") or re.fullmatch(r"gemini-(\d[\d.]*-flash(-lite)?|2\.5-pro|4-[a-z]+|flash-latest|pro-latest)", n)]
    for name in try_these:
        t = time.time()
        try:
            out = common.ask_model('Svara med JSON {"ok": true, "sprak": "svenska"} och inget annat.',
                                   max_tokens=60, model=name, fallback=False)
            print(f"  {name}: {time.time() - t:.1f}s  {out.strip()[:80]}")
        except Exception as e:
            print(f"  {name}: ! {str(e)[:200]}")


if __name__ == "__main__":
    if sys.argv[1:] == ["check"]:
        check()
        check_gemini()
