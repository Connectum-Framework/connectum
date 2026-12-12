#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p gen
cd gen
curl -fsSLO 'https://raw.githubusercontent.com/capnproto/capnproto/v1.1.0/c++/samples/calculator{.capnp,-client.c++}'
sha256sum -c <<'CHECKSUM'
fb047c7193e4028bfc11c70ea5eb34d205707ceef68db614dc0a22ad40a8d279  calculator.capnp
218fbb85c60de0b07be1efd603a064b7d604dd9b417cebda84ae1cc855632ff9  calculator-client.c++
CHECKSUM
capnp compile -o"$PWD/../node_modules/.bin/capnpc-js" -o"$PWD/../node_modules/.bin/capnpc-dts" -oc++ calculator.capnp
g++ -std=c++17 calculator-client.c++ calculator.capnp.c++ \
  -Wl,-Bstatic -lcapnp-rpc -lcapnp -lkj-async -lkj -Wl,-Bdynamic -pthread -o client
