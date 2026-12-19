#!/usr/bin/env bash
# Monthly budget for the project with e-mail alerts, plus a hard-ish cap: at
# 100 % the budget-cap function (budget-cap/main.py) enforces public access
# prevention on the frames bucket, so frames stop being served and stop costing
# egress. The site, sGTM and everything else keep running. Safe to run again —
# that is also how to update the function or the amount.
#
# The block is never lifted automatically. Lift it (e.g. next month, or after
# raising the budget) with:
#   gcloud storage buckets update gs://fractals-516614-frames gs://fractals-516614-frames-us \
#     --no-public-access-prevention --configuration=fractals
set -euo pipefail

export CLOUDSDK_ACTIVE_CONFIG_NAME=fractals
PROJECT=fractals-516614
REGION=europe-west1
# Every public frames bucket (space-separated): the bulk one (us-central1) and
# the start one (europe-west1) — see frameUrl in web/app.js.
BUCKETS="${CAP_BUCKETS:-fractals-516614-frames-us fractals-516614-frames}"
AMOUNT="${BUDGET_AMOUNT:-500CZK}"
BUDGET_NAME="fractals monthly cap"
TOPIC=budget-cap
FUNCTION=budget-cap
ROLE_ID=frameBucketCapper
# Enforcing public access prevention counts as an IAM change, hence setIamPolicy.
ROLE_PERMS=storage.buckets.get,storage.buckets.update,storage.buckets.getIamPolicy,storage.buckets.setIamPolicy
SA_NAME=budget-cap
SA="$SA_NAME@$PROJECT.iam.gserviceaccount.com"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

# --billing-project: billing APIs otherwise count against gcloud's shared quota.
gc() { gcloud --project="$PROJECT" --billing-project="$PROJECT" --quiet "$@"; }

echo "== APIs"
gc services enable billingbudgets.googleapis.com cloudbilling.googleapis.com \
  pubsub.googleapis.com cloudfunctions.googleapis.com run.googleapis.com \
  eventarc.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  cloudresourcemanager.googleapis.com

# Looked up, not hard-coded: the repo is public.
BILLING_ACCOUNT=$(gc billing projects describe "$PROJECT" --format='value(billingAccountName)')
BILLING_ACCOUNT=${BILLING_ACCOUNT#billingAccounts/}
[ -n "$BILLING_ACCOUNT" ] || { echo "No billing account linked to $PROJECT" >&2; exit 1; }

echo "== Topic"
gc pubsub topics describe "$TOPIC" >/dev/null 2>&1 || gc pubsub topics create "$TOPIC"

echo "== Service account (may only switch the frame buckets' public access prevention)"
if ! gc iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gc iam service-accounts create "$SA_NAME" --display-name="Budget cap for the frames bucket"
  sleep 10
fi
if ! gc iam roles describe "$ROLE_ID" >/dev/null 2>&1; then
  gc iam roles create "$ROLE_ID" --title="Frame bucket capper" \
    --permissions="$ROLE_PERMS" --stage=GA
else
  gc iam roles update "$ROLE_ID" --permissions="$ROLE_PERMS" >/dev/null
fi
# A new custom role takes a while before a bucket policy accepts it.
for BUCKET in $BUCKETS; do
  for i in $(seq 1 12); do
    gc storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" \
      --role="projects/$PROJECT/roles/$ROLE_ID" >/dev/null && break
    [ "$i" = 12 ] && exit 1
    echo "   role not visible yet, retrying in 15 s"; sleep 15
  done
done

echo "== Function"
gc functions deploy "$FUNCTION" --gen2 --region="$REGION" --runtime=python312 \
  --source="$HERE/budget-cap" --entry-point=cap --trigger-topic="$TOPIC" \
  --service-account="$SA" --trigger-service-account="$SA" \
  --set-env-vars="^;^CAP_BUCKETS=${BUCKETS// /,}" --memory=256Mi --max-instances=1
gc run services add-iam-policy-binding "$FUNCTION" --region="$REGION" \
  --member="serviceAccount:$SA" --role=roles/run.invoker >/dev/null

echo "== Budget ($AMOUNT, alerts at 50/90/100 %)"
EXISTING=$(gc billing budgets list --billing-account="$BILLING_ACCOUNT" \
  --filter="displayName=\"$BUDGET_NAME\"" --format='value(name)')
COMMON=(--budget-amount="$AMOUNT"
  --notifications-rule-pubsub-topic="projects/$PROJECT/topics/$TOPIC")
if [ -z "$EXISTING" ]; then
  gc billing budgets create --billing-account="$BILLING_ACCOUNT" \
    --display-name="$BUDGET_NAME" --filter-projects="projects/$PROJECT" \
    --calendar-period=month "${COMMON[@]}" \
    --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
else
  # update spells the threshold flag differently from create.
  gc billing budgets update "$EXISTING" --billing-account="$BILLING_ACCOUNT" "${COMMON[@]}" \
    --clear-threshold-rules --add-threshold-rule=percent=0.5 \
    --add-threshold-rule=percent=0.9 --add-threshold-rule=percent=1.0 >/dev/null
fi

echo "Done. Current public access prevention:"
for BUCKET in $BUCKETS; do
  echo "  $BUCKET: $(gc storage buckets describe "gs://$BUCKET" --format='value(public_access_prevention)')"
done
