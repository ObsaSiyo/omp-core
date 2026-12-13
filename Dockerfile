# syntax=docker/dockerfile:1.7-labs
###############################################################################
# omp-core app image; native addon is installed from omp-api's platform
# package rather than compiling Rust from the application source tree.
#
# Stages: wheel-builder (omp_rpc), pi-base (Bun/Python/native addon),
# pi-runtime (application source and dependencies).
###############################################################################

ARG BUN_VERSION=1.4.5

# 1) wheel-builder — omp-rpc wheel
############################
FROM python:3.12-slim-bookworm AS wheel-builder

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --upgrade pip build

WORKDIR /src
COPY sdk/python/omp-rpc /src
RUN python -m build --wheel --outdir /out

############################
# 2) pi-base — python + bun + native platform leaf + omp_rpc + omp shim
#
# Sharable runtime base. Derived images (pi-runtime below, Dockerfile.robomp)
# extend this and overlay their own source tree. Default PI_ROOT=/work/pi is
# friendly to derived images that mount a host pi checkout there; pi-runtime
# overrides it to /pi because its source is baked in.
############################
FROM python:3.12-slim-bookworm AS pi-base

ARG BUN_VERSION
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    BUN_INSTALL=/opt/bun \
    PI_ROOT=/work/pi \
    CARGO_HOME=/data/cache/cargo \
    CARGO_TARGET_DIR=/data/cache/cargo-target \
    RUSTUP_HOME=/data/cache/rustup \
    PATH=/opt/bun/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/bun-node-fallback-bin

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git curl ca-certificates unzip openssh-client tini sqlite3 \
        build-essential pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}" \
    && /opt/bun/bin/bun --version

# `node` → bun, last on PATH (same layout as the oven/bun images) so
# `#!/usr/bin/env node` package bins (oxlint, oxfmt, …) run for every uid.
# Bun's own fallback is a /tmp/bun-node-<hash> dir created 0700 by the first
# user that needs it; the image build runs as root, so it would bake a dir
# no robomp slot user can enter.
RUN mkdir -p /usr/local/bun-node-fallback-bin \
    && ln -s /opt/bun/bin/bun /usr/local/bun-node-fallback-bin/node

# Rustup launcher only — the real toolchain is fetched lazily into RUSTUP_HOME
# on first cargo invocation, driven by pi's `rust-toolchain.toml`. Keeps the
# image small while sharing the toolchain across reboots when /data is mounted.
RUN curl -fsSL https://sh.rustup.rs -o /tmp/rustup-init.sh \
    && CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup-bootstrap \
       sh /tmp/rustup-init.sh -y --no-modify-path --default-toolchain none --profile minimal \
    && rm -f /tmp/rustup-init.sh \
    && rm -rf /usr/local/rustup-bootstrap \
    && /usr/local/cargo/bin/rustup --version

# The API project publishes version-matched platform leaves. Keep the host
# addon available to mounted worktrees through the loader's /opt/bun/bin probe.
ARG NATIVE_VERSION=19.4.11
RUN set -eux; \
    case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) exit 1 ;; esac; \
    tag="linux-$arch"; \
    bun add --global "@oh-my-pi/pi-natives-$tag@$NATIVE_VERSION"; \
    leaf="/opt/bun/install/global/node_modules/@oh-my-pi/pi-natives-$tag"; \
    cp "$leaf/pi_natives.$tag.node" /opt/bun/bin/; \
    mkdir -p /usr/share/doc/omp; \
    cp "$leaf/THIRD-PARTY-NOTICES.txt" /usr/share/doc/omp/

# omp-rpc Python wheel.
COPY --from=wheel-builder /out/*.whl /tmp/wheels/
RUN pip install /tmp/wheels/omp_rpc-*.whl && rm -rf /tmp/wheels

# Legal payload for the OMP license and the native addon installed above.
COPY LICENSE /usr/share/doc/omp/

# `omp` shim — runs the coding-agent CLI against $PI_ROOT via Bun. Derived
# images override PI_ROOT to point at wherever their pi source lives.
RUN printf '%s\n' \
    '#!/usr/bin/env bash' \
    'set -euo pipefail' \
    ': "${PI_ROOT:=/work/pi}"' \
    'if [ ! -d "$PI_ROOT/packages/coding-agent" ]; then' \
    '  echo "pi: PI_ROOT=$PI_ROOT does not look like a pi checkout" >&2' \
    '  exit 127' \
    'fi' \
    'exec bun "$PI_ROOT/packages/coding-agent/src/cli.ts" "$@"' \
    > /usr/local/bin/omp \
    && chmod +x /usr/local/bin/omp

############################
# 3) pi-runtime — pi-base + app source + bun install (DEFAULT)
#
# A self-contained, runnable omp image. `docker run oh-my-pi/pi:dev --help`
# Just Works without a host checkout.
############################
FROM pi-base AS pi-runtime

ENV PI_ROOT=/pi
WORKDIR /pi

# Install dependencies from manifests before copying application source.
# Keep Git-based API runtime JS generation after that copy.
COPY --parents \
    package.json bun.lock bunfig.toml \
    patches/*.patch \
    tsconfig.base.json tsconfig.json \
    packages/*/package.json \
    packages/tsconfig.workspace.json \
    python/robomp/web/package.json \
    /pi/

RUN bun install --frozen-lockfile --ignore-scripts

# Pi source. `Dockerfile.dockerignore` keeps **/node_modules out of the context
# so stale isolated-linker symlinks from a host install can't shadow the
# hoisted node_modules that `bun install` just produced.
COPY . /pi/
# Dependency lifecycle scripts were skipped while the app source was absent.
RUN bun --cwd=node_modules/@oh-my-pi/pi-natives run build:runtime

# Generate the hosted viewer metadata and the embedded relay extension that
# `--ignore-scripts` skipped above. The root prepare script normally handles
# them on a vanilla install.
RUN bun --cwd=packages/coding-agent run gen:export-viewer && \
    bun --cwd=packages/browser-relay run gen:embedded

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/omp"]
CMD ["--help"]
