#!/usr/bin/env bash
#
# setup-env.sh: installs what drumline is built with into this directory, so that a build doesn't depend on
# the machine's own Node.js: in .venv, Node.js with its npm, at .node-version's exact version, which nodeenv
# downloads prebuilt from nodejs.org; and in each package's node_modules, the npm packages of its
# package-lock.json. The machine needs only python3, with its venv module.
#
# To use them, put .venv/bin first in PATH: `source .venv/bin/activate`.
#
# Safe to rerun: it rebuilds only what's missing or out of date, each from scratch, and does nothing when
# neither is. Each folder keeps the hash of the files it was made from, in .made-from, written last, so an
# install that failed partway is made again.
set -euo pipefail
cd "$(dirname "$0")"

packages=(drumline-lib drumline-server drumline-worker drumline-client)

made_from() { cat setup-env.sh "$@" | git hash-object --stdin; }
current() { # the folder, then the files it's made from
    [[ -e $1/.made-from && $(<"$1/.made-from") == "$(made_from "${@:2}")" ]]
}

if ! current .venv requirements.txt .node-version; then
    echo "installing Node.js $(<.node-version), in .venv"
    rm -rf .venv
    python3 -m venv .venv
    .venv/bin/python -m pip --disable-pip-version-check --no-input --quiet install \
        --require-virtualenv --require-hashes --only-binary :all: -r requirements.txt
    # nodeenv would install into another environment that's active, so it's told this one.
    VIRTUAL_ENV=$PWD/.venv .venv/bin/nodeenv --python-virtualenv --prebuilt --node="$(<.node-version)" --quiet
    made_from requirements.txt .node-version >.venv/.made-from
fi
export PATH="$PWD/.venv/bin:$PATH"

for p in "${packages[@]}"; do
    # .node-version too: a package may install something built for one version of Node.js
    files=("$p/package.json" "$p/package-lock.json" .node-version)
    if ! current "$p/node_modules" "${files[@]}"; then
        echo "installing the npm packages of $p"
        (cd "$p" && npm ci --no-audit --no-fund --loglevel=error)
        made_from "${files[@]}" >"$p/node_modules/.made-from"
    fi
done
