#!/usr/bin/env bash
# Deploys the public demo to Vercel at https://outcomeagent.app (or $DOMAIN).
# Needs `vercel login` first. Safe to rerun: every step skips or overwrites what's already there.
#
# Uploads only what .vercelignore allows (code, no personal files). Sets production env vars
# from .env without printing them: OUTCOME_MODE=demo always; ANTHROPIC_API_KEY and the model and
# limit overrides only if set. Gmail tokens and DATABASE_URL are never uploaded: the demo needs
# neither.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT="${PROJECT:-outcome-agent}"
DOMAIN="${DOMAIN:-outcomeagent.app}"

vercel whoami >/dev/null 2>&1 || { echo "Not logged in to Vercel: run \`vercel login\` first." >&2; exit 1; }

if [ ! -f .vercel/project.json ]; then
  vercel link --yes --project "$PROJECT"
fi

# The app lives in web/ of a pnpm workspace; Vercel installs from the repo root.
vercel project update "$PROJECT" \
  --root-directory web \
  --framework nextjs \
  --node-version 22.x \
  --source-files-outside-root-directory >/dev/null

# Read one value from .env without echoing it.
env_value() {
  [ -f .env ] || return 0
  { grep -E "^$1=" .env || true; } | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

set_env() { # name value [sensitive]
  local flag="--no-sensitive"
  [ "${3:-}" = sensitive ] && flag="--sensitive"
  printf '%s' "$2" | vercel env add "$1" production --force $flag >/dev/null
  echo "  set $1"
}

echo "Production environment:"
set_env OUTCOME_MODE demo
set_env ENABLE_EXPERIMENTAL_COREPACK 1
key="$(env_value ANTHROPIC_API_KEY)"
if [ -n "$key" ]; then
  set_env ANTHROPIC_API_KEY "$key" sensitive
else
  echo "  ANTHROPIC_API_KEY is empty in .env: the demo will run on cached and free results"
fi
for name in MATCH_MODEL DRAFT_MODEL RESUME_MODEL DEMO_LIVE_PER_HOUR DEMO_REQUESTS_PER_HOUR; do
  v="$(env_value "$name")"
  if [ -n "$v" ]; then set_env "$name" "$v"; fi
done
unset key

echo "Deploying to production..."
url="$(vercel deploy --prod --yes)"
echo "  $url"

echo "Domains:"
vercel domains add "$DOMAIN" "$PROJECT" 2>&1 | tail -2 || true
vercel domains add "www.$DOMAIN" "$PROJECT" 2>&1 | tail -2 || true

cat <<EOF

DNS (Cloudflare, proxy status "DNS only", grey cloud):
  A      @    76.76.21.21
  CNAME  www  cname.vercel-dns.com
www redirects to $DOMAIN through web/vercel.json.
Check with: vercel domains inspect $DOMAIN
Then test the live site: BASE_URL=https://$DOMAIN pnpm e2e
EOF
