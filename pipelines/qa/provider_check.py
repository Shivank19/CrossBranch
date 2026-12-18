"""Explicit opt-in, tiny structured-output check for the selected provider.

Run manually: python -m pipelines.qa.provider_check
This makes ONE real inference request; it does not run retrieval or extraction.
"""
import json
from pathlib import Path

from dotenv import load_dotenv

from pipelines.qa.answer_question import check_schema
from pipelines.qa.providers import provider_config, create_client, model_options
from pipelines.qa.inference_metrics import measured_completion


def check_provider():
    load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)
    config = provider_config()
    client = create_client(config)
    schema = {"type": "object", "properties": {"status": {"type": "string", "enum": ["ok"]}},
              "required": ["status"], "additionalProperties": False}
    result = measured_completion(client, {
        "model": config.model, "messages": [
            {"role": "system", "content": "Return only the requested JSON object."},
            {"role": "user", "content": 'Return {"status":"ok"}.'}],
        "response_format": {"type": "json_schema", "json_schema": {
            "name": "provider_check", "strict": True, "schema": schema}},
        "max_completion_tokens": 512, "temperature": 0,
        **model_options(client, config.model),
    }, "provider_check")
    if not result.choices or result.choices[0].finish_reason != "stop":
        raise ValueError("The provider check returned incomplete output.")
    data = json.loads(result.choices[0].message.content or "")
    check_schema(data, schema)
    if data["status"] != "ok":
        raise ValueError("The provider check did not return status=ok.")
    return {"provider": config.name, "model": config.model, "structured_output": "ok"}


def main():
    try:
        print(json.dumps(check_provider()))
    except Exception as error:
        # Never print raw provider error bodies, requests or credentials.
        print(f"Provider check failed: {type(error).__name__}, HTTP {getattr(error, 'status_code', None) or 'unavailable'}. Check server configuration, model JSON support and quota.")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
