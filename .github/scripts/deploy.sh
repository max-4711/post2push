#!/usr/bin/env bash
set -euo pipefail

archive=${1:?Usage: deploy.sh /path/to/deploy.zip}
: "${DEPLOY_HOST:?Set the DEPLOY_HOST environment variable}"
: "${DEPLOY_USER:?Set the DEPLOY_USER environment variable}"
: "${DEPLOY_PATH:?Set the DEPLOY_PATH environment variable}"
: "${DEPLOY_SSH_KEY:?Set the DEPLOY_SSH_KEY environment secret}"
port=${DEPLOY_PORT:-22}

if [[ ! -f "$archive" ||
      ! "$DEPLOY_HOST" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ||
      ! "$DEPLOY_USER" =~ ^[A-Za-z0-9_][A-Za-z0-9_-]*$ ||
      ! "$port" =~ ^[0-9]{1,5}$ ||
      ! "$DEPLOY_PATH" =~ ^/home/[A-Za-z0-9_-]+/[A-Za-z0-9._/-]+$ ]]; then
    echo "Invalid archive, SSH hostname, username, port, or application path." >&2
    exit 1
fi
port=$((10#$port))
if (( port < 1 || port > 65535 )); then
    echo "DEPLOY_PORT must be between 1 and 65535." >&2
    exit 1
fi
IFS=/ read -r -a components <<< "$DEPLOY_PATH"
for component in "${components[@]:1}"; do
    if [[ -z "$component" || "$component" == . || "$component" == .. ]]; then
        echo "DEPLOY_PATH must be an explicit application path without empty, . or .. components." >&2
        exit 1
    fi
done
if [[ "$DEPLOY_PATH" == */ ]]; then
    echo "DEPLOY_PATH must not end with a slash." >&2
    exit 1
fi

umask 077
ssh_directory=$(mktemp -d)
trap 'rm -f "$ssh_directory/key"; rmdir "$ssh_directory"' EXIT
printf '%s\n' "$DEPLOY_SSH_KEY" > "$ssh_directory/key"
ssh-keygen -y -P '' -f "$ssh_directory/key" > /dev/null
options=(
    -i "$ssh_directory/key"
    -o UserKnownHostsFile=/dev/null
    -o GlobalKnownHostsFile=/dev/null
    -o StrictHostKeyChecking=no
    -o UpdateHostKeys=no
    -o BatchMode=yes
    -o IdentitiesOnly=yes
    -o ConnectTimeout=15
    -o ServerAliveInterval=15
    -o ServerAliveCountMax=3
)
target="$DEPLOY_USER@$DEPLOY_HOST"

ssh "${options[@]}" -p "$port" "$target" \
    "test -d '$DEPLOY_PATH' && test -w '$DEPLOY_PATH' && command -v unzip >/dev/null"
scp "${options[@]}" -P "$port" "$archive" "$target:$DEPLOY_PATH/deploy.zip"
ssh "${options[@]}" -p "$port" "$target" "bash -s -- '$DEPLOY_PATH'" <<'REMOTE'
set -euo pipefail
umask 022
cd "$1"
unzip -tq deploy.zip
mkdir -p config management tmp
printf '%s\n' 'Require all denied' > config/.htaccess
printf '%s\n' 'Require all denied' > management/.htaccess
unzip -oq deploy.zip
rm -f deploy.zip
touch tmp/restart.txt
echo "Deployment extracted; Passenger restart requested."
REMOTE
