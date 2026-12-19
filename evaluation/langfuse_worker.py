"""Explicit Langfuse publisher, executed with credentials only after approval.

No model calls. Fixed destination and project identity; no redirects or SDK global
hooks. The caller retains operation receipts. Replays use fixed dataset/trace/score
IDs and discover existing named configuration before creating anything.
"""
import json
from urllib.parse import quote

BASE = "https://cloud.langfuse.com"


def publish(job):
    project_id = job.get("expected_project_id")
    if not isinstance(project_id, str) or not project_id.strip():
        raise ValueError("Explicit Langfuse project required")
    plan = job["plan"]
    if plan.get("base_url") != BASE or plan.get("project_id") != project_id:
        raise ValueError("Unexpected Langfuse destination")
    import httpx
    credentials = job["credentials"]
    public, secret = credentials["LANGFUSE_PUBLIC_KEY"], credentials["LANGFUSE_SECRET_KEY"]
    if not public.startswith("pk-lf-") or not secret.startswith("sk-lf-"):
        raise ValueError("Invalid project credentials")
    with httpx.Client(base_url=BASE, auth=(public, secret), timeout=30, follow_redirects=False) as client:
        def request(method, path, body=None, missing=False):
            result = client.request(method, path, json=body,
                headers={"x-langfuse-ingestion-version": "4"} if "/otel/" in path else {})
            if missing and result.status_code == 404:
                return None
            if result.status_code not in {200, 201, 202}:
                raise RuntimeError("Langfuse HTTP " + str(result.status_code) + " on " + path.split("?")[0])
            data = result.json()
            if "/otel/" in path and data.get("partialSuccess", {}).get("rejectedSpans", 0) not in {0, "0"}:
                raise RuntimeError("Langfuse rejected observations")
            return data

        def receipt(step, **data):
            print(json.dumps({"step": step, **data}), flush=True)

        projects = request("GET", "/api/public/projects").get("data", [])
        if {p["id"] for p in projects} != {project_id}:
            raise ValueError("API key is not scoped to the Stay Focused project")
        receipt("project_verified", project_id=project_id)
        prompt = plan["prompt"]
        found = request("GET", "/api/public/v2/prompts/" + quote(prompt["name"], safe="") + "?label=evaluation", missing=True)
        if found and found.get("prompt") != prompt["prompt"]:
            raise ValueError("Managed prompt differs; create a separately versioned proposal")
        if not found:
            found = request("POST", "/api/public/v2/prompts", prompt)
        receipt("prompt", name=prompt["name"], version=found.get("version"))
        configs = request("GET", "/api/public/score-configs?limit=100").get("data", [])
        score_ids = []
        for config in plan["score_configs"]:
            existing = next((c for c in configs if c["name"] == config["name"] and not c.get("isArchived")), None)
            if existing and (existing.get("dataType") != config["dataType"] or existing.get("categories") != config.get("categories")):
                raise ValueError("Existing human score configuration differs")
            made = existing or request("POST", "/api/public/score-configs", config)
            score_ids.append(made["id"])
        queues = request("GET", "/api/public/annotation-queues?limit=100").get("data", [])
        queue = next((q for q in queues if q["name"] == plan["queue"]["name"]), None)
        if queue and set(queue.get("scoreConfigIds", [])) != set(score_ids):
            raise ValueError("Existing annotation queue has different score configurations")
        queue = queue or request("POST", "/api/public/annotation-queues", {**plan["queue"], "scoreConfigIds": score_ids})
        receipt("annotation_queue", id=queue["id"])
        for dataset in plan["datasets"]:
            existing = request("GET", "/api/public/v2/datasets/" + quote(dataset["name"], safe=""), missing=True)
            if existing and existing.get("metadata", {}).get("dataset_sha256") != dataset["metadata"]["dataset_sha256"]:
                raise ValueError("Dataset snapshot differs")
            made = existing or request("POST", "/api/public/v2/datasets", dataset)
            receipt("dataset", name=dataset["name"], id=made["id"])
        for item in plan["items"]:
            existing = request("GET", "/api/public/dataset-items/" + quote(item["id"], safe=""), missing=True)
            if existing:
                if existing.get("input") != item.get("input") or existing.get("expectedOutput") != item.get("expectedOutput"):
                    raise ValueError("Refusing to overwrite a modified dataset item")
            else:
                request("POST", "/api/public/dataset-items", item)
        receipt("dataset_items", count=len(plan["items"]))
        for offset in range(0, len(plan["spans"]), 20):
            payload = {"resourceSpans": [{"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "stay-focused-evaluation"}}]},
                "scopeSpans": [{"scope": {"name": "stay-focused.offline-import", "version": "1"}, "spans": plan["spans"][offset:offset+20]}]}]}
            request("POST", "/api/public/otel/v1/traces", payload)
        receipt("observations_accepted", count=len(plan["spans"]))
        for item in plan["run_items"]:
            request("POST", "/api/public/dataset-run-items", item)
        for item in plan["scores"]:
            request("POST", "/api/public/scores", item)
        receipt("experiment_results", run_items=len(plan["run_items"]), scores=len(plan["scores"]))
        # New project: <=100 references. Inspect existing items before adding any.
        path = "/api/public/annotation-queues/" + quote(queue["id"], safe="") + "/items"
        items = request("GET", path + "?limit=100").get("data", [])
        present = {item["objectId"] for item in items}
        for trace in plan["review_trace_ids"]:
            if trace not in present:
                request("POST", path, {"objectId": trace, "objectType": "TRACE", "status": "PENDING"})
        # Read back datasets and queue counts, not just write acknowledgements.
        summary = []
        for dataset in plan["datasets"]:
            readback = request("GET", "/api/public/v2/datasets/" + quote(dataset["name"], safe=""))
            summary.append({"name": dataset["name"], "items": len(readback.get("items", []))})
        queue_items = request("GET", path + "?limit=100")
        receipt("readback", datasets=summary, queued_items=len(queue_items.get("data", [])),
            project_url=BASE + "/project/" + project_id,
            annotation_url=BASE + "/project/" + project_id + "/annotation-queues/" + queue["id"] + "/items")
