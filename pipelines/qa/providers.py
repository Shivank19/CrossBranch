"""Inference provider boundary. No automatic cross-provider fallback.

The existing SDK exception classes are the common error contract for both
transports, keeping validation/retry callers independent of HTTP wire formats.
Cloudflare uses httpx directly; no OpenAI SDK or new dependency is required.
"""
from copy import deepcopy
from dataclasses import dataclass
import json
import math
import os
import re
from types import SimpleNamespace

import httpx
from groq import (APIError, APIStatusError, APIConnectionError, APITimeoutError,
                  BadRequestError, RateLimitError, AuthenticationError,
                  PermissionDeniedError, InternalServerError)

GROQ_DEFAULT_MODEL = "qwen/qwen3.8-27b"
CF_DEFAULT_MODEL = "@cf/openai/gpt-oss-20b"


def validate_model(model):
    if not isinstance(model, str) or not model.strip():
        raise ValueError("Configure a nonempty inference model.")


def provider_name(client=None):
    value = getattr(client, "provider_name", None)
    if isinstance(value, str) and value in {"groq", "cloudflare", "ollama"}:
        return value
    value = os.getenv("LLM_PROVIDER", "groq").strip().lower()
    if value not in {"groq", "cloudflare", "ollama"}:
        raise ValueError("LLM_PROVIDER must be groq, cloudflare or ollama.")
    return value


def provider_label(client=None):
    return {"groq": "Groq", "cloudflare": "Cloudflare", "ollama": "Ollama"}[provider_name(client)]


@dataclass(frozen=True)
class ProviderConfig:
    name: str
    model: str
    timeout: float
    json_mode: str = "json_schema"
    reasoning: str = "low"
    base_url: str = "http://127.0.0.1:11434"
    num_ctx: int = 16384

    @property
    def cache_namespace(self):
        namespace = ["provider-v1", self.name, self.model, self.json_mode, self.reasoning]
        return namespace + [self.base_url, self.num_ctx] if self.name == "ollama" else namespace


def provider_config(model=None):
    name = provider_name()
    selected = model or os.getenv("LLM_MODEL") or os.getenv(
        {"groq": "GROQ_MODEL", "cloudflare": "CLOUDFLARE_MODEL", "ollama": "OLLAMA_MODEL"}[name]
    ) or {"groq": GROQ_DEFAULT_MODEL, "cloudflare": CF_DEFAULT_MODEL, "ollama": "qwen3:4b"}[name]
    selected = selected.strip()
    validate_model(selected)
    if name == "cloudflare" and not selected.startswith(("@cf/", "@hf/")):
        raise ValueError("CLOUDFLARE_MODEL must use a Workers AI model ID such as @cf/openai/gpt-oss-20b.")
    try:
        timeout = float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "300") if name == "ollama"
                        else os.getenv("LLM_TIMEOUT_SECONDS", "30"))
    except ValueError as error:
        raise ValueError("LLM_TIMEOUT_SECONDS must be a positive finite number.") from error
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("LLM_TIMEOUT_SECONDS must be a positive finite number.")
    mode = os.getenv("CLOUDFLARE_JSON_MODE", "json_schema").strip()
    reasoning = os.getenv("CLOUDFLARE_REASONING_EFFORT", "low").strip()
    if name == "cloudflare":
        if mode not in {"json_schema", "json_object"}:
            raise ValueError("CLOUDFLARE_JSON_MODE must be json_schema or json_object.")
        if reasoning not in {"low", "medium", "high"}:
            raise ValueError("CLOUDFLARE_REASONING_EFFORT must be low, medium or high.")
    if name == "ollama":
        base = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
        url = httpx.URL(base)
        if url.scheme not in {"http", "https"} or not url.host or url.userinfo or url.query or url.fragment or url.path not in {"", "/"}:
            raise ValueError("OLLAMA_BASE_URL must be a server origin, e.g. http://127.0.0.1:11434.")
        context = int(os.getenv("OLLAMA_NUM_CTX", "16384"))
        if context < 1024:
            raise ValueError("OLLAMA_NUM_CTX must be at least 1024.")
        return ProviderConfig(name, selected, timeout, "json_schema", "off", base, context)
    return ProviderConfig(name, selected, timeout, mode, reasoning)


def model_options(client, model):
    if provider_name(client) == "ollama":
        return {}
    if provider_name(client) == "cloudflare":
        if model.startswith("@cf/openai/gpt-oss-"):
            return {"reasoning_effort": os.getenv("CLOUDFLARE_REASONING_EFFORT", "low")}
        return {}
    if model == GROQ_DEFAULT_MODEL:
        return {"reasoning_effort": "none"}
    return {"reasoning_effort": "low"} if model in {"openai/gpt-oss-20b", "openai/gpt-oss-120b"} else {}


def cloudflare_request(request, config):
    """Translate without mutating prompts, source text or application schemas."""
    result = deepcopy(request)
    validate_model(result.get("model"))
    if "max_completion_tokens" in result:
        result["max_tokens"] = result.pop("max_completion_tokens")
    result["stream"] = False
    result["options"] = {"rejectIfBusy": True}
    if result["model"].startswith("@cf/openai/gpt-oss-"):
        result["reasoning_effort"] = config.reasoning
    else:
        result.pop("reasoning_effort", None)
    format_ = result.get("response_format", {})
    if format_.get("type") == "json_schema":
        wrapper = format_["json_schema"]
        schema = wrapper.get("schema", wrapper)
        if config.json_mode == "json_schema":
            # Workers AI JSON Mode accepts the schema directly, without the
            # OpenAI name/strict/schema envelope.
            result["response_format"] = {"type": "json_schema", "json_schema": schema}
        else:
            result["response_format"] = {"type": "json_object"}
            # compact_messages removed the in-prompt schema for strict requests.
            # Restore it exactly once when explicitly using JSON-object mode.
            result["messages"].append({"role": "user", "content": json.dumps({
                "task": "Return only JSON matching this output_schema.",
                "output_schema": schema,
            }, ensure_ascii=False, separators=(",", ":"))})
    return result


class CloudflareClient:
    provider_name = "cloudflare"

    def __init__(self, config, account_id, token, *, transport=None):
        self.config = config
        self.endpoint = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions"
        self._token = token
        self._transport = transport  # httpx.MockTransport in offline tests.
        self.chat = SimpleNamespace(completions=self)

    def create(self, **request):
        body = cloudflare_request(request, self.config)
        # Per-call ownership guarantees cleanup on success, validation and errors.
        with httpx.Client(timeout=self.config.timeout, transport=self._transport,
                          follow_redirects=False) as client:
            try:
                response = client.post(self.endpoint, json=body,
                    headers={"Authorization": f"Bearer {self._token}"})
            except httpx.TimeoutException as error:
                raise APITimeoutError(request=error.request) from error
            except httpx.RequestError as error:
                raise APIConnectionError(message="Could not connect to Cloudflare.", request=error.request) from error
        if response.status_code >= 400:
            # Raw provider bodies may contain source text; never put them in the
            # exception message returned to the UI. Keep status/headers for metrics.
            try:
                detail = response.json()
            except ValueError:
                detail = None
            if response.status_code == 400 and "json mode couldn't be met" in json.dumps(detail).lower():
                detail = {"error": {"code": "json_validate_failed",
                                    "message": "Cloudflare could not satisfy JSON mode."}}
            classes = {400: BadRequestError, 401: AuthenticationError,
                       403: PermissionDeniedError, 429: RateLimitError}
            error_class = classes.get(response.status_code,
                InternalServerError if response.status_code >= 500 else APIStatusError)
            raise error_class(f"Cloudflare request failed (HTTP {response.status_code}).",
                              response=response, body=detail)
        try:
            data = response.json()
            if not isinstance(data, dict) or not isinstance(data.get("choices"), list) or not data["choices"]:
                raise ValueError("Missing choices")
            choices = []
            for choice in data["choices"]:
                content = choice["message"].get("content")
                if content is not None and not isinstance(content, str):
                    raise ValueError("Non-text completion")
                choices.append(SimpleNamespace(finish_reason=choice.get("finish_reason"),
                    message=SimpleNamespace(content=content)))
            usage = data.get("usage")
            if usage is not None and not isinstance(usage, dict):
                raise ValueError("Invalid usage envelope")
            return SimpleNamespace(choices=choices, usage=usage)
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            raise APIError("Cloudflare returned an invalid completion envelope.",
                           request=response.request, body=None) from error


class OllamaClient:
    """Native local chat API, adapted to the existing completion contract."""
    provider_name = "ollama"

    def __init__(self, config, *, transport=None):
        self.config = config
        self._transport = transport
        self.chat = SimpleNamespace(completions=self)

    def create(self, **request):
        format_ = request.get("response_format", {})
        schema = format_.get("json_schema", {})
        body = {"model": request["model"], "messages": deepcopy(request["messages"]),
                "stream": False, "think": False,
                "options": {"num_ctx": self.config.num_ctx,
                            "num_predict": request.get("max_completion_tokens", request.get("max_tokens", 3500)),
                            "temperature": request.get("temperature", 0)}}
        if format_.get("type") == "json_schema":
            body["format"] = schema.get("schema", schema)
        elif format_.get("type") == "json_object":
            body["format"] = "json"
        with httpx.Client(timeout=self.config.timeout, transport=self._transport,
                          follow_redirects=False, trust_env=False) as client:
            try:
                response = client.post(self.config.base_url + "/api/chat", json=body)
            except httpx.TimeoutException as error:
                raise APITimeoutError(request=error.request) from error
            except httpx.RequestError as error:
                raise APIConnectionError(message="Could not connect to Ollama. Check the local server.", request=error.request) from error
        if response.status_code >= 400:
            classes = {400: BadRequestError, 401: AuthenticationError,
                       403: PermissionDeniedError, 429: RateLimitError}
            cls = classes.get(response.status_code, InternalServerError if response.status_code >= 500 else APIStatusError)
            message = "Ollama model not found. Check OLLAMA_MODEL and ollama list." if response.status_code == 404 else f"Ollama request failed (HTTP {response.status_code})."
            raise cls(message, response=response, body=None)
        try:
            data = response.json()
            content = data["message"]["content"]
            if data.get("done") is not True or not isinstance(content, str) or not content.strip():
                raise ValueError("Incomplete or empty response")
            prompt = data.get("prompt_eval_count", 0)
            completion = data.get("eval_count", 0)
            return SimpleNamespace(choices=[SimpleNamespace(
                finish_reason=data.get("done_reason", "stop"),
                message=SimpleNamespace(content=content))],
                usage={"prompt_tokens": prompt, "completion_tokens": completion,
                       "total_tokens": prompt + completion})
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            raise APIError("Ollama returned an invalid completion envelope.", request=response.request, body=None) from error


def create_client(config=None):
    config = config or provider_config()
    if config.name == "ollama":
        return OllamaClient(config)
    if config.name == "groq":
        from groq import Groq
        if not os.getenv("GROQ_API_KEY", "").strip():
            raise ValueError("Set GROQ_API_KEY in the root .env.")
        client = Groq(timeout=config.timeout, max_retries=0)
        client.provider_name = "groq"
        return client
    account = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
    token = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
    if not re.fullmatch(r"[a-fA-F0-9]{32}", account):
        raise ValueError("Set CLOUDFLARE_ACCOUNT_ID to your 32-character account ID in the root .env.")
    if not token:
        raise ValueError("Set CLOUDFLARE_API_TOKEN in the root .env.")
    return CloudflareClient(config, account, token)
