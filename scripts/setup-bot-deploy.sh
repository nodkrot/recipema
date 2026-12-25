#!/usr/bin/env bash
# One-time setup that lets .github/workflows/deploy-bot.yml deploy the Telegram bot.
# Run it as a project owner, for example in https://shell.cloud.google.com. Safe to run again.
#
# It creates a "bot-deployer" service account that only that workflow, on master, can use.
# No key is created.
set -euo pipefail

PROJECT_ID=recipema-87dbb
PROJECT_NUMBER=825031651097
REPO_ID=156332215 # nodkrot/recipema; unlike the name, the id can't be reused by someone else
WORKFLOW=nodkrot/recipema/.github/workflows/deploy-bot.yml@refs/heads/master

DEPLOYER=bot-deployer@$PROJECT_ID.iam.gserviceaccount.com
POOL=projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github

export CLOUDSDK_CORE_PROJECT=$PROJECT_ID CLOUDSDK_CORE_DISABLE_PROMPTS=1

# Retries while Google catches up with something created a moment ago.
retry() {
  for _ in 1 2 3 4 5; do
    "$@" >/dev/null && return
    sleep 10
  done
  echo "Failed: $*" >&2
  return 1
}

echo "Turning on the sign-in APIs..."
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com

echo "Creating the service account..."
gcloud iam service-accounts describe "$DEPLOYER" >/dev/null 2>&1 ||
  gcloud iam service-accounts create bot-deployer --display-name "Telegram bot deploys (GitHub Actions)"

# What the Firebase CLI reads besides the function itself. It sees that the bot's secrets
# exist, not their values.
echo "Creating the role..."
PERMISSIONS=firebase.projects.get,secretmanager.secrets.get,secretmanager.versions.get,serviceusage.services.use
if gcloud iam roles describe botDeployer --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud iam roles update botDeployer --project "$PROJECT_ID" --permissions "$PERMISSIONS" >/dev/null
else
  gcloud iam roles create botDeployer --project "$PROJECT_ID" --title "Bot deployer" \
    --permissions "$PERMISSIONS" >/dev/null
fi

echo "Granting access..."
for role in roles/cloudfunctions.developer "projects/$PROJECT_ID/roles/botDeployer"; do
  retry gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member "serviceAccount:$DEPLOYER" --role "$role" --condition None
done

# The bot is built and runs as the compute account; the Firebase CLI also checks the appspot one.
for account in "$PROJECT_NUMBER-compute@developer.gserviceaccount.com" "$PROJECT_ID@appspot.gserviceaccount.com"; do
  if gcloud iam service-accounts describe "$account" >/dev/null 2>&1; then
    retry gcloud iam service-accounts add-iam-policy-binding "$account" \
      --member "serviceAccount:$DEPLOYER" --role roles/iam.serviceAccountUser
  fi
done

echo "Trusting the GitHub workflow..."
gcloud iam workload-identity-pools describe github --location global >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create github --location global --display-name "GitHub Actions"

provider=(recipema --location global --workload-identity-pool github
  --attribute-mapping "google.subject=assertion.sub,attribute.repository_id=assertion.repository_id"
  --attribute-condition "assertion.repository_id == '$REPO_ID' && assertion.workflow_ref == '$WORKFLOW'")
if gcloud iam workload-identity-pools providers describe recipema \
  --location global --workload-identity-pool github >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers update-oidc "${provider[@]}"
else
  gcloud iam workload-identity-pools providers create-oidc "${provider[@]}" \
    --issuer-uri https://token.actions.githubusercontent.com
fi

retry gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/$POOL/attribute.repository_id/$REPO_ID"

echo "Done. The bot can now deploy from GitHub."
