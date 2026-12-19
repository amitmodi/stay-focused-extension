"""Isolated OCI worker. Executed locally or over SSH stdin.

Only public, privacy-reviewed, masked metadata is accepted by the local launcher.
Uses an existing instance identity or an explicitly selected OCI CLI session.
Credentials are read by the OCI SDK locally, never copied into jobs or reports.
SDK retries are disabled. A dispatched request with no receipt must not be replayed
automatically, since it may have been processed and billed.
"""
import json
from pathlib import Path
import time


def normalize_usage(chat):
    usage = getattr(chat, "usage", None)
    if usage is None:
        return None
    inp = getattr(usage, "prompt_tokens", None)
    out = getattr(usage, "completion_tokens", None)
    total = getattr(usage, "total_tokens", None)
    reasoning = getattr(getattr(usage, "completion_tokens_details", None), "reasoning_tokens", None)
    cached = getattr(getattr(usage, "prompt_tokens_details", None), "cached_tokens", None)
    if not all(type(v) is int and v >= 0 for v in (inp, out, total)):
        return None
    if total == inp + out:
        normalized_output = out
    elif type(reasoning) is int and reasoning >= 0 and total == inp + out + reasoning:
        normalized_output = out + reasoning
    else:
        return None
    return {"input_tokens": inp, "output_tokens": normalized_output, "total_tokens": total,
            "reasoning_tokens": reasoning if type(reasoning) is int and 0 <= reasoning <= normalized_output else None,
            "cached_input_tokens": cached if type(cached) is int and 0 <= cached <= inp else None}


def connection(auth=None):
    import oci
    if auth is None:
        from os import environ as values
        region, compartment = values.get("OCI_REGION"), values.get("OCI_COMPARTMENT_ID")
        if not region or not compartment or values.get("OCI_AUTH_MODE", "instance_principal") != "instance_principal":
            raise ValueError("Existing OCI instance configuration unavailable")
        signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    else:
        if auth.get("mode") != "security_token" or not all(auth.get(k) for k in ("config_file", "profile", "region", "compartment")):
            raise ValueError("Explicit OCI session configuration required")
        config = oci.config.from_file(file_location=auth["config_file"], profile_name=auth["profile"])
        if not config.get("security_token_file") or not config.get("key_file"):
            raise ValueError("Selected OCI profile is not a session profile")
        signer = oci.auth.signers.SecurityTokenSigner(
            Path(config["security_token_file"]).read_text().strip(),
            oci.signer.load_private_key_from_file(config["key_file"]))
        region, compartment = auth["region"], auth["compartment"]
    client = oci.generative_ai_inference.GenerativeAiInferenceClient(
        {"region": region}, signer=signer, timeout=(10, 45), retry_strategy=oci.retry.NoneRetryStrategy())
    return client, region, compartment


def run_job(job, auth=None):
    import oci
    if job["model"] not in {"xai.grok-4.6", "xai.grok-4.7"} or not 0 < len(job["requests"]) <= 200:
        raise ValueError("Unapproved model or request count")
    if not 1 <= job["max_completion_tokens"] <= 1000:
        raise ValueError("Invalid completion cap")
    client, region, compartment = connection(auth)
    m = oci.generative_ai_inference.models
    for item in job["requests"]:
        if set(item["input"]) != {"title", "channel", "description"}:
            raise ValueError("Unexpected model input")
        print(json.dumps({"case_id": item["case_id"], "state": "dispatched", "model": job["model"]}), flush=True)
        started = time.monotonic()
        row = {"case_id": item["case_id"], "state": "complete", "model": job["model"], "response": None,
               "error": None, "usage": None, "cost_usd": None, "provider_region": region}
        try:
            request = m.GenericChatRequest(
                messages=[m.SystemMessage(content=[m.TextContent(text=job["prompt"])]),
                          m.UserMessage(content=[m.TextContent(text=json.dumps(item["input"], ensure_ascii=False))])],
                temperature=0, reasoning_effort="LOW", max_completion_tokens=job["max_completion_tokens"],
                response_format=m.JsonSchemaResponseFormat(json_schema=m.ResponseJsonSchema(
                    name="stay_focused_video_category", schema=job["schema"], is_strict=True)))
            response = client.chat(m.ChatDetails(compartment_id=compartment,
                serving_mode=m.OnDemandServingMode(model_id=job["model"]), chat_request=request))
            chat = response.data.chat_response
            row["usage"] = normalize_usage(chat)
            row["service_tier"] = str(getattr(chat, "service_tier", "standard") or "standard").lower()
            # Parse without logging raw responses or exception text.
            content = chat.choices[0].message.content
            text = next(c.text for c in content if getattr(c, "type", None) == "TEXT")
            obj = json.loads(text)
            # Only categorical fields may leave the worker, including on errors.
            if not isinstance(obj, dict) or set(obj) != set(job["schema"]["properties"]):
                raise ValueError("Invalid response")
            for field, value in obj.items():
                if value not in job["schema"]["properties"][field]["enum"]:
                    raise ValueError("Invalid response")
            row["response"] = obj
        except (ValueError, StopIteration, AttributeError, IndexError, TypeError):
            row["error"] = "invalid_response"
        except Exception as exc:
            status = getattr(exc, "status", None)
            row["error"] = "rate_limited" if status == 429 else "provider_failure"
            if type(status) is int:
                row["http_status"] = status
        row["duration_ms"] = round((time.monotonic() - started) * 1000, 2)
        print(json.dumps(row), flush=True)
        if row.get("http_status") in {401, 403, 404}:
            raise RuntimeError("OCI access unavailable; stopped before further model requests")
