import json
import os
import uuid
from datetime import datetime, timezone
from typing import Any

import boto3
from botocore.exceptions import ClientError

VALID_URGENCIES = {"urgent", "high", "normal"}
VALID_STATUSES = {"open", "pickedUp"}

TABLE_NAME = os.environ.get("TABLE_NAME", "WinterBlanketDrops")
ALLOWED_ORIGIN = os.environ.get("ALLOWED_ORIGIN", "*")

_dynamodb = None


def get_table():
    global _dynamodb
    if _dynamodb is None:
        region = os.environ.get("AWS_REGION", "ap-south-1")
        _dynamodb = boto3.resource("dynamodb", region_name=region)
    return _dynamodb.Table(TABLE_NAME)


def _headers() -> dict[str, str]:
    return {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,X-Idempotency-Key",
    }


def _response(status_code: int, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": _headers(),
        "body": json.dumps(payload),
    }


def _parse_body(event: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    raw = event.get("body")
    if raw is None or raw == "":
        return {}, None
    if isinstance(raw, dict):
        return raw, None
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            return None, "Request body must be a JSON object."
        return parsed, None
    except json.JSONDecodeError:
        return None, "Invalid JSON body."


def _method_and_id(event: dict[str, Any]) -> tuple[str, str | None]:
    http_ctx = (event.get("requestContext") or {}).get("http") or {}
    method = (event.get("httpMethod") or http_ctx.get("method") or "GET").upper()

    path_params = event.get("pathParameters") or {}
    drop_id = path_params.get("id")
    if not drop_id:
        query_params = event.get("queryStringParameters") or {}
        drop_id = query_params.get("id")
    if not drop_id:
        raw_path = (event.get("rawPath") or event.get("path") or "").rstrip("/")
        parts = [p for p in raw_path.split("/") if p]
        if len(parts) >= 2 and parts[-2] == "drops":
            drop_id = parts[-1]
    return method, drop_id


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    method, drop_id = _method_and_id(event)

    if method == "OPTIONS":
        return {"statusCode": 204, "headers": _headers(), "body": ""}

    table = get_table()

    try:
        if method == "GET":
            res = table.scan()
            items = res.get("Items", [])
            items.sort(key=lambda x: x.get("createdAt", ""), reverse=True)
            return _response(200, {"drops": items})

        if method == "POST":
            body, err = _parse_body(event)
            if err:
                return _response(400, {"error": err})

            locality = str(body.get("locality", "")).strip()
            if not locality:
                return _response(400, {"error": "locality is required."})

            try:
                count = int(body.get("count", 0))
            except (TypeError, ValueError):
                return _response(400, {"error": "count must be an integer."})
            if count <= 0 or count > 10000:
                return _response(400, {"error": "count must be between 1 and 10000."})

            urgency = str(body.get("urgency", "normal")).strip()
            if urgency not in VALID_URGENCIES:
                return _response(400, {"error": "urgency must be urgent, high, or normal."})

            headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
            idempotency_key = (
                str(body.get("idempotencyKey") or headers.get("x-idempotency-key") or "").strip()
                or str(uuid.uuid4())
            )
            drop_id = str(body.get("id") or f"drop-{idempotency_key[:12]}")
            now = datetime.now(timezone.utc).isoformat()

            item = {
                "id": drop_id,
                "idempotencyKey": idempotency_key,
                "locality": locality,
                "count": count,
                "urgency": urgency,
                "status": "open",
                "donor": str(body.get("donor", "")).strip()[:80],
                "notes": str(body.get("notes", "")).strip()[:240],
                "createdAt": now,
                "updatedAt": now,
            }

            try:
                table.put_item(
                    Item=item,
                    ConditionExpression="attribute_not_exists(id)",
                )
                return _response(201, {"drop": item, "deduplicated": False})
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                    existing = table.get_item(Key={"id": drop_id}).get("Item")
                    return _response(200, {"drop": existing, "deduplicated": True})
                raise

        if method == "PATCH":
            if not drop_id:
                return _response(400, {"error": "drop id is required."})
            body, err = _parse_body(event)
            if err:
                return _response(400, {"error": err})

            status = body.get("status")
            if status is not None and status not in VALID_STATUSES:
                return _response(400, {"error": "status must be open or pickedUp."})

            urgency = body.get("urgency")
            if urgency is not None and urgency not in VALID_URGENCIES:
                return _response(400, {"error": "urgency must be urgent, high, or normal."})

            now = datetime.now(timezone.utc).isoformat()
            expr_parts = ["updatedAt = :updatedAt"]
            names: dict[str, str] = {}
            values: dict[str, Any] = {":updatedAt": now}

            if status is not None:
                expr_parts.append("#st = :status")
                names["#st"] = "status"
                values[":status"] = status
            if urgency is not None:
                expr_parts.append("urgency = :urgency")
                values[":urgency"] = urgency
            if "notes" in body:
                expr_parts.append("notes = :notes")
                values[":notes"] = str(body.get("notes", "")).strip()[:240]

            try:
                update_kwargs: dict[str, Any] = {
                    "Key": {"id": drop_id},
                    "UpdateExpression": "SET " + ", ".join(expr_parts),
                    "ConditionExpression": "attribute_exists(id)",
                    "ExpressionAttributeValues": values,
                    "ReturnValues": "ALL_NEW",
                }
                if names:
                    update_kwargs["ExpressionAttributeNames"] = names
                res = table.update_item(**update_kwargs)
                return _response(200, {"drop": res.get("Attributes")})
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                    return _response(404, {"error": "Drop not found."})
                raise

        if method == "DELETE":
            if not drop_id:
                return _response(400, {"error": "drop id is required."})
            try:
                table.delete_item(
                    Key={"id": drop_id},
                    ConditionExpression="attribute_exists(id)",
                )
                return _response(200, {"deleted": drop_id})
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                    return _response(404, {"error": "Drop not found."})
                raise

        return _response(405, {"error": f"Unsupported method: {method}"})

    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "DynamoDBError")
        return _response(500, {"error": f"Storage error: {code}"})