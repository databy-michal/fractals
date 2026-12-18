#!/usr/bin/env bash
# Server-side GTM on Cloud Run, sized to cost next to nothing: both services
# scale to zero and to one instance at most. Safe to run again — that is also
# how to update the image (":stable" is resolved at deploy time).
#
# Needs the server container's config string in ~/.config/pf2027-sgtm.txt
# (GTM → Admin → Container Settings); it is stored in Secret Manager.
set -euo pipefail

export CLOUDSDK_ACTIVE_CONFIG_NAME=fractals
PROJECT=fractals-516614
REGION=europe-west1
DOMAIN=sgtm.michal.filipek.online
CONFIG_FILE="${SGTM_CONFIG_FILE:-$HOME/.config/pf2027-sgtm.txt}"
SECRET=sgtm-container-config
SA_NAME=sgtm-run
SA="$SA_NAME@$PROJECT.iam.gserviceaccount.com"
IMAGE=gcr.io/cloud-tagging-10302018/gtm-cloud-image:stable

gc() { gcloud --project="$PROJECT" --quiet "$@"; }
[ -s "$CONFIG_FILE" ] || { echo "Missing $CONFIG_FILE" >&2; exit 1; }

echo "== Secret"
gc services enable run.googleapis.com secretmanager.googleapis.com
if ! gc secrets describe "$SECRET" >/dev/null 2>&1; then
  gc secrets create "$SECRET" --replication-policy=user-managed --locations="$REGION"
fi
# A new version only when the value changed.
if ! gc secrets versions access latest --secret="$SECRET" 2>/dev/null | cmp -s - "$CONFIG_FILE"; then
  gc secrets versions add "$SECRET" --data-file="$CONFIG_FILE"
fi

echo "== Service account (may read this one secret, nothing else)"
if ! gc iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gc iam service-accounts create "$SA_NAME" --display-name="Server-side GTM"
  sleep 10 # a new account takes a moment to be usable in IAM policies
fi
gc secrets add-iam-policy-binding "$SECRET" --member="serviceAccount:$SA" \
  --role=roles/secretmanager.secretAccessor >/dev/null

deploy() { # name, extra env
  gc run deploy "$1" --region="$REGION" --image="$IMAGE" --service-account="$SA" \
    --set-secrets="CONTAINER_CONFIG=$SECRET:latest" --set-env-vars="$2" \
    --cpu=1 --memory=512Mi --min-instances=0 --max-instances=1 \
    --cpu-throttling --cpu-boost --timeout=60 --allow-unauthenticated
}

echo "== Cloud Run"
deploy sgtm-preview RUN_AS_PREVIEW_SERVER=true
PREVIEW_URL=$(gc run services describe sgtm-preview --region="$REGION" --format='value(status.url)')
deploy sgtm "PREVIEW_SERVER_URL=$PREVIEW_URL"
URL=$(gc run services describe sgtm --region="$REGION" --format='value(status.url)')

echo "== Domain"
if ! gc beta run domain-mappings describe --domain="$DOMAIN" --region="$REGION" >/dev/null 2>&1; then
  gc beta run domain-mappings create --service=sgtm --domain="$DOMAIN" --region="$REGION"
fi

echo "== Health"
curl -fsS --max-time 60 "$URL/healthy" && echo
echo "DNS record to add: $DOMAIN  CNAME  ghs.googlehosted.com."
