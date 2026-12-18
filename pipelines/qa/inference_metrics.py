"""Request-scoped inference measurements; no prompts, answers or credentials logged."""
from contextvars import ContextVar
from dataclasses import dataclass, field
from functools import wraps
import json
import logging
import math
import os
from pathlib import Path
from time import perf_counter
from dotenv import load_dotenv
from pipelines.qa.providers import provider_name, CloudflareClient, cloudflare_request

logger = logging.getLogger("uvicorn.error")
ACTIVE_TRACE = ContextVar("crossbranch_inference_trace", default=None)


def request_profile(request):
    messages = request.get("messages", [])
    system = "\n".join(message.get("content", "") for message in messages if message["role"] == "system")
    user = "\n".join(message.get("content", "") for message in messages if message["role"] != "system")
    schema = json.dumps(request.get("response_format", {}), ensure_ascii=False, separators=(",", ":"))
    chars = len(system) + len(user) + len(schema)
    return {"system_characters": len(system), "user_characters": len(user),
            "response_format_characters": len(schema), "total_prompt_characters": chars,
            "estimated_input_tokens": (chars + 3) // 4,
            "max_output_tokens": request.get("max_completion_tokens", request.get("max_tokens"))}


@dataclass
class InferenceTrace:
    calls: list = field(default_factory=list)
    wait_seconds: float = 0.0
    max_wait_seconds: float = 30.0
    cache_hit: bool = False

    def summary(self):
        observed = [call for call in self.calls if call.get("usage")]
        return {
            "provider_attempts": len(self.calls), "rate_limit_wait_seconds": round(self.wait_seconds, 3),
            "wait_budget_seconds": self.max_wait_seconds, "cache_hit": self.cache_hit,
            "estimated_input_tokens": sum(call["estimated_input_tokens"] for call in self.calls),
            "observed_prompt_tokens": sum(call["usage"].get("prompt_tokens", 0) for call in observed),
            "observed_completion_tokens": sum(call["usage"].get("completion_tokens", 0) for call in observed),
            "usage_observed_calls": len(observed),
            "estimate_note": "Character proxy, not billed tokens. Observed usage excludes attempts without usage data.",
            "stages": self.calls,
        }


def measure_analysis(function):
    @wraps(function)
    def measured(*args, **kwargs):
        load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)
        budget = float(os.getenv("CROSSBRANCH_QA_WAIT_SECONDS", "30"))
        if not math.isfinite(budget) or budget < 0:
            raise ValueError("CROSSBRANCH_QA_WAIT_SECONDS must be a finite nonnegative number.")
        trace = InferenceTrace(max_wait_seconds=budget)
        token = ACTIVE_TRACE.set(trace)
        started = perf_counter()
        try:
            result = function(*args, **kwargs)
            result["inference_metrics"] = trace.summary()
            result["timings_seconds"] = {
                "analysis_total": round(perf_counter() - started, 3),
                "provider_calls": round(sum(call["seconds"] for call in trace.calls), 3),
                "rate_limit_wait": round(trace.wait_seconds, 3),
            }
            return result
        finally:
            logger.info("Crossbranch inference: %s", json.dumps({
                "seconds": round(perf_counter() - started, 3), **trace.summary(),
            }, separators=(",", ":")))
            ACTIVE_TRACE.reset(token)
    return measured


def measured_completion(client, request, stage):
    trace = ACTIVE_TRACE.get()
    if trace is None:
        return client.chat.completions.create(**request)
    wire_request = cloudflare_request(request, client.config) if isinstance(client, CloudflareClient) else request
    record = {"stage": stage, "provider": provider_name(client),
              "model": request.get("model"), **request_profile(wire_request), "status": "failed"}
    started = perf_counter()
    try:
        result = client.chat.completions.create(**request)
        record["status"] = "ok"
        usage = getattr(result, "usage", None)
        if usage is not None:
            if hasattr(usage, "model_dump"):
                usage = usage.model_dump()
            elif not isinstance(usage, dict):
                usage = vars(usage)
            record["usage"] = {key: usage[key] for key in ("prompt_tokens", "completion_tokens", "total_tokens") if isinstance(usage.get(key), int)}
            details = usage.get("completion_tokens_details") or {}
            if isinstance(details, dict) and isinstance(details.get("reasoning_tokens"), int):
                record["usage"]["reasoning_tokens"] = details["reasoning_tokens"]
        return result
    except Exception as error:
        record["error_type"] = type(error).__name__
        response = getattr(error, "response", None)
        if response is not None:
            record["http_status"] = response.status_code
            record["rate_limit_headers"] = {key: response.headers[key] for key in (
                "retry-after", "x-ratelimit-limit-requests", "x-ratelimit-limit-tokens",
                "x-ratelimit-remaining-requests", "x-ratelimit-remaining-tokens",
                "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens",
            ) if key in response.headers}
        raise
    finally:
        record["seconds"] = round(perf_counter() - started, 3)
        trace.calls.append(record)


def compact_messages(messages, response_format):
    """Supply a schema once, retaining it in-message for JSON-object fallback.

    Scientific strings are preserved exactly. Only JSON framing is compacted.
    """
    strict = response_format.get("type") == "json_schema"
    seen_schema = False
    result = []
    for message in messages:
        message = dict(message)
        if message.get("role") != "system":
            try:
                payload = json.loads(message["content"])
            except (ValueError, TypeError, KeyError):
                payload = None
            if isinstance(payload, dict):
                if "output_schema" in payload:
                    if strict or seen_schema:
                        payload.pop("output_schema")
                    else:
                        seen_schema = True
                message["content"] = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        result.append(message)
    return result
