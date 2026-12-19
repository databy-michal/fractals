"""Spending cap for the frames bucket(s).

Cloud Billing posts the budget's state to a Pub/Sub topic several times a day.
Once the month's actual cost reaches the budget, this function enforces public
access prevention on the bucket: allUsers stops being honoured, the frames stop
being served, and the bucket stops costing egress. The IAM policy itself is not
touched, so lifting it is one command (see scripts/setup-budget-cap.sh).

Billing data arrives hours late, so this stops spending *near* the budget, not
exactly at it. It never lifts the block by itself.
"""
import base64
import json
import os

import functions_framework
from google.api_core.exceptions import NotFound
from google.cloud import storage

# Comma-separated: every public frames bucket (start + bulk).
BUCKETS = [b.strip() for b in os.environ["CAP_BUCKETS"].split(",") if b.strip()]


@functions_framework.cloud_event
def cap(event):
    message = event.data["message"]
    data = json.loads(base64.b64decode(message["data"]))
    cost = float(data.get("costAmount", 0))
    budget = float(data.get("budgetAmount", 0))
    currency = data.get("currencyCode", "")
    print(f"budget {data.get('budgetDisplayName')!r}: {cost} / {budget} {currency}")

    if budget <= 0 or cost < budget:
        return

    client = storage.Client()
    for name in BUCKETS:
        try:
            bucket = client.get_bucket(name)
        except NotFound:
            print(f"gs://{name} no longer exists")
            continue
        if bucket.iam_configuration.public_access_prevention == "enforced":
            print(f"gs://{name} already blocked")
            continue
        bucket.iam_configuration.public_access_prevention = "enforced"
        bucket.patch()
        print(f"CAP REACHED: public access to gs://{name} blocked")
