import json
import unittest
from unittest.mock import patch

from botocore.exceptions import ClientError

import lambda_function


class FakeTable:
    def __init__(self):
        self.items = {}

    def scan(self):
        return {"Items": list(self.items.values())}

    def get_item(self, Key):
        item = self.items.get(Key["id"])
        return {"Item": item} if item else {}

    def put_item(self, Item, ConditionExpression=None):
        item_id = Item["id"]
        if ConditionExpression == "attribute_not_exists(id)" and item_id in self.items:
            raise ClientError(
                {"Error": {"Code": "ConditionalCheckFailedException", "Message": "Exists"}},
                "PutItem",
            )
        self.items[item_id] = dict(Item)

    def update_item(self, Key, UpdateExpression, ConditionExpression=None, ExpressionAttributeValues=None, ExpressionAttributeNames=None, ReturnValues=None):
        item_id = Key["id"]
        if ConditionExpression == "attribute_exists(id)" and item_id not in self.items:
            raise ClientError(
                {"Error": {"Code": "ConditionalCheckFailedException", "Message": "Missing"}},
                "UpdateItem",
            )
        item = dict(self.items[item_id])
        vals = ExpressionAttributeValues or {}
        item["updatedAt"] = vals.get(":updatedAt", item.get("updatedAt"))
        if ":status" in vals:
            item["status"] = vals[":status"]
        if ":urgency" in vals:
            item["urgency"] = vals[":urgency"]
        if ":notes" in vals:
            item["notes"] = vals[":notes"]
        self.items[item_id] = item
        return {"Attributes": item}

    def delete_item(self, Key, ConditionExpression=None):
        item_id = Key["id"]
        if ConditionExpression == "attribute_exists(id)" and item_id not in self.items:
            raise ClientError(
                {"Error": {"Code": "ConditionalCheckFailedException", "Message": "Missing"}},
                "DeleteItem",
            )
        del self.items[item_id]


class TestLambdaContract(unittest.TestCase):
    def setUp(self):
        self.fake_table = FakeTable()
        self.patcher = patch.object(lambda_function, "get_table", return_value=self.fake_table)
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()

    def test_crud_idempotency_and_cors(self):
        opt = lambda_function.lambda_handler({"httpMethod": "OPTIONS", "path": "/drops"}, None)
        self.assertEqual(opt["statusCode"], 204)

        payload = {
            "locality": "FC Road Bus Stop",
            "count": 15,
            "urgency": "urgent",
            "idempotencyKey": "idem-1234567890",
        }
        create_1 = lambda_function.lambda_handler(
            {"httpMethod": "POST", "path": "/drops", "body": json.dumps(payload)}, None
        )
        self.assertEqual(create_1["statusCode"], 201)
        drop = json.loads(create_1["body"])["drop"]
        drop_id = drop["id"]

        create_2 = lambda_function.lambda_handler(
            {"httpMethod": "POST", "path": "/drops", "body": json.dumps(payload)}, None
        )
        self.assertEqual(create_2["statusCode"], 200)
        self.assertTrue(json.loads(create_2["body"])["deduplicated"])

        listed = lambda_function.lambda_handler({"httpMethod": "GET", "path": "/drops"}, None)
        self.assertEqual(len(json.loads(listed["body"])["drops"]), 1)

        patched = lambda_function.lambda_handler(
            {
                "httpMethod": "PATCH",
                "path": f"/drops/{drop_id}",
                "body": json.dumps({"status": "pickedUp"}),
            },
            None,
        )
        self.assertEqual(patched["statusCode"], 200)
        self.assertEqual(json.loads(patched["body"])["drop"]["status"], "pickedUp")

        deleted = lambda_function.lambda_handler(
            {"httpMethod": "DELETE", "path": f"/drops/{drop_id}"}, None
        )
        self.assertEqual(deleted["statusCode"], 200)

        missing = lambda_function.lambda_handler(
            {"httpMethod": "DELETE", "path": f"/drops/{drop_id}"}, None
        )
        self.assertEqual(missing["statusCode"], 404)

    def test_validation_rejects_bad_payload(self):
        bad = lambda_function.lambda_handler(
            {"httpMethod": "POST", "path": "/drops", "body": json.dumps({"locality": "", "count": -2})},
            None,
        )
        self.assertEqual(bad["statusCode"], 400)


if __name__ == "__main__":
    unittest.main()