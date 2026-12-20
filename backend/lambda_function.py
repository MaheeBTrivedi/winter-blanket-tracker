import json
import os
import time
import uuid
from decimal import Decimal
from typing import Any

import boto3
from boto3.dynamodb.conditions import Attr
from botocore.exceptions import ClientError

REGION = os.environ.get("AWS_REGION", "ap-south-1")
TABLE_NAME = os.environ.get("TABLE_NAME", "blanket_run_drops")

dynamodb = boto3.resource("dynamodb", region_name=REGION)
table = dynamodb.Table(TABLE_NAME)

CORS_HEADERS = {
    "Access-Control-Allow-Origin": os.environ.get("ALLOWED_ORIGIN", "*"),
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Content-Type": "application/json",
}

URGENCY_RANK = {"urgent": 0, "high": 1, "normal": 2}


def _json_default(obj: Any) -> Any:
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


def _response(status_code: int, body: Any) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": CORS_HEADERS,
        "body": json.dumps(body, default=_json_default),
    }


def _parse_body(event: dict[str, Any]) -> dict[str, Any]:
    raw = event.get("body")
    if not raw:
        return {}
    if isinstance(raw, dict):
        return raw
    return json.loads(raw)


def _extract_method(event: dict[str, Any]) -> str:
    http = event.get("requestContext", {}).get("http", {})
    if http.get("method"):
        return http["method"].upper()
    return (event.get("httpMethod") or "GET").upper()


def _extract_path_id(event: dict[str, Any]) -> str | None:
    path_params = event.get("pathParameters") or {}
    if path_params.get("id"):
        return path_params["id"]

    raw_path = event.get("rawPath") or event.get("path") or ""
    parts = [p for p in raw_path.strip("/").split("/") if p]
    if len(parts) >= 2 and parts[-2] == "drops":
        return parts[-1]
    return None


def _normalize_urgency(value: Any) -> str:
    val = str(value or "normal").strip().lower()
    return val if val in URGENCY_RANK else "normal"


def _list_drops(query_params: dict[str, Any]) -> dict[str, Any]:
    scan_kwargs: dict[str, Any] = {}
    area_q = (query_params.get("area") or query_params.get("q") or "").strip().lower()
    status_q = (query_params.get("status") or "").strip().lower()

    filters = []
    if status_q == "open":
        filters.append(Attr("pickedUp").eq(False))
    elif status_q in ("done", "picked_up", "picked-up"):
        filters.append(Attr("pickedUp").eq(True))

    if filters:
        combined = filters[0]
        for expr in filters[1:]:
            combined = combined & expr
        scan_kwargs["FilterExpression"] = combined

    items: list[dict[str, Any]] = []
    resp = table.scan(**scan_kwargs)
    items.extend(resp.get("Items", []))
    while "LastEvaluatedKey" in resp:
        scan_kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
        resp = table.scan(**scan_kwargs)
        items.extend(resp.get("Items", []))

    if area_q:
        items = [
            it
            for it in items
            if area_q in str(it.get("locality", "")).lower()
            or area_q in str(it.get("donor", "")).lower()
            or area_q in str(it.get("note", "")).lower()
        ]

    items.sort(
        key=lambda it: (
            1 if it.get("pickedUp") else 0,
            URGENCY_RANK.get(str(it.get("urgency", "normal")).lower(), 9),
            str(it.get("createdAt", "")),
        )
    )
    # Reverse createdAt tie-breaker to newest first within same pickedUp + urgency
    items.sort(
        key=lambda it: (
            1 if it.get("pickedUp") else 0,
            URGENCY_RANK.get(str(it.get("urgency", "normal")).lower(), 9),
        )
    )
    return _response(200, {"items": items})


def _create_drop(payload: dict[str, Any]) -> dict[str, Any]:
    locality = str(payload.get("locality") or "").strip()
    if not locality:
        return _response(400, {"error": "locality is required"})

    try:
        count = max(1, int(payload.get("count", 1)))
    except (TypeError, ValueError):
        return _response(400, {"error": "count must be a positive integer"})

    item = {
        "id": str(payload.get("id") or f"entry-{uuid.uuid4().hex[:10]}"),
        "donor": str(payload.get("donor") or "Walk-in donor").strip(),
        "locality": locality,
        "count": count,
        "urgency": _normalize_urgency(payload.get("urgency")),
        "pickedUp": bool(payload.get("pickedUp", False)),
        "note": str(payload.get("note") or "").strip(),
        "createdAt": str(
            payload.get("createdAt")
            or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        ),
    }
    table.put_item(Item=item)
    return _response(201, item)


def _patch_drop(drop_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    if "pickedUp" not in payload and "urgency" not in payload and "note" not in payload:
        return _response(400, {"error": "no updatable fields provided"})

    expr_parts: list[str] = []
    expr_names: dict[str, str] = {}
    expr_values: dict[str, Any] = {}

    if "pickedUp" in payload:
        expr_parts.append("#pickedUp = :pickedUp")
        expr_names["#pickedUp"] = "pickedUp"
        expr_values[":pickedUp"] = bool(payload["pickedUp"])

    if "urgency" in payload:
        expr_parts.append("#urgency = :urgency")
        expr_names["#urgency"] = "urgency"
        expr_values[":urgency"] = _normalize_urgency(payload["urgency"])

    if "note" in payload:
        expr_parts.append("#note = :note")
        expr_names["#note"] = "note"
        expr_values[":note"] = str(payload["note"]).strip()

    try:
        res = table.update_item(
            Key={"id": drop_id},
            UpdateExpression="SET " + ", ".join(expr_parts),
            ExpressionAttributeNames=expr_names,
            ExpressionAttributeValues=expr_values,
            ConditionExpression="attribute_exists(id)",
            ReturnValues="ALL_NEW",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return _response(404, {"error": "drop not found"})
        raise

    return _response(200, res["Attributes"])


def _delete_drop(drop_id: str) -> dict[str, Any]:
    try:
        table.delete_item(
            Key={"id": drop_id},
            ConditionExpression="attribute_exists(id)",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return _response(404, {"error": "drop not found"})
        raise

    return _response(200, {"deleted": True, "id": drop_id})


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    method = _extract_method(event)
    if method == "OPTIONS":
        return {"statusCode": 204, "headers": CORS_HEADERS, "body": ""}

    drop_id = _extract_path_id(event)
    query_params = event.get("queryStringParameters") or {}

    try:
        if method == "GET":
            return _list_drops(query_params)

        payload = _parse_body(event)
        if method == "POST":
            return _create_drop(payload)
        if method == "PATCH" and drop_id:
            return _patch_drop(drop_id, payload)
        if method == "DELETE" and drop_id:
            return _delete_drop(drop_id)

        return _response(405, {"error": f"Unsupported route: {method}"})
    except json.JSONDecodeError:
        return _response(400, {"error": "Invalid JSON body"})
    except ClientError as exc:
        return _response(
            502,
            {"error": exc.response.get("Error", {}).get("Message", "DynamoDB error")},
        )