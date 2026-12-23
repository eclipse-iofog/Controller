# Stage 1 — EdgeOps Console static SPA 
# ioFog overrides: EDGEOPS_CONSOLE_REPO=https://github.com/eclipse-iofog/edgeops-console
#                   EDGEOPS_CONSOLE_FLAVOR=iofog
# node:24-bookworm — pin manifest list digest for reproducible multi-arch builds
FROM node:24-bookworm@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624 AS console-builder

ARG EDGEOPS_CONSOLE_REPO=https://github.com/Datasance/edgeops-console
ARG EDGEOPS_CONSOLE_VERSION=v1.2.0
ARG EDGEOPS_CONSOLE_FLAVOR=datasance

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /tmp/console-src

RUN VERSION="${EDGEOPS_CONSOLE_VERSION}" \
    && if [ "${VERSION#v}" = "${VERSION}" ]; then VERSION="v${VERSION}"; fi \
    && git clone --depth 1 --branch "${VERSION}" "${EDGEOPS_CONSOLE_REPO}" .

RUN npm ci --legacy-peer-deps

RUN VITE_DISTRIBUTION="${EDGEOPS_CONSOLE_FLAVOR}" sh package.sh

RUN test -f build/index.html \
    && test -d build/assets \
    && mkdir -p /tmp/console \
    && cp -a build /tmp/console/build


FROM node:24-bookworm@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624 AS builder

ARG PKG_VERSION

WORKDIR /tmp

RUN npm i -g npm@11

COPY package.json .

COPY . .

RUN npm i --build-from-source --force

RUN npm version $PKG_VERSION --allow-same-version --no-git-tag-version

RUN npm pack

# Unpack the module next to its lockfile, so the runtime stage installs the locked versions and overrides.
RUN mkdir -p /tmp/controller-pkg \
    && tar -xzf /tmp/controller-*.tgz -C /tmp/controller-pkg --strip-components=1 \
    && cp /tmp/package-lock.json /tmp/controller-pkg/package-lock.json \
    && chmod +x /tmp/controller-pkg/src/main.js


# ubi9/nodejs-24-minimal:latest — pin manifest list digest for reproducible multi-arch builds
FROM registry.access.redhat.com/ubi9/nodejs-24-minimal@sha256:5fd5dc4d0e3387046294edadb589224d928df9cf6714e08419a692d4375130d5

ARG EDGEOPS_CONSOLE_VERSION=v1.2.0
ARG IMAGE_REGISTRY
ARG OCI_SOURCE_REPO
ARG CONTROLLER_DISTRIBUTION=iofog
ARG RBAC_API_VERSION=iofog.org/v3

USER root
# Install dependencies for logging and development
RUN microdnf install -y g++ make && microdnf clean all

# Install Python and pip
RUN microdnf install -y python3 && \
    ln -sf python3 /usr/bin/python && \
    python3 -m ensurepip && \
    pip3 install --no-cache --upgrade pip setuptools && \
    microdnf install -y shadow-utils && \
    microdnf clean all
RUN microdnf install -y tzdata &&  microdnf clean all
RUN microdnf -y remove microdnf
RUN useradd --uid 10000 --create-home runner
RUN mkdir -p /var/log/iofog-controller && \
    chown runner:runner /var/log/iofog-controller && \
    chmod 755 /var/log/iofog-controller

COPY --from=console-builder /tmp/console/build /home/runner/static/console
RUN echo "${EDGEOPS_CONSOLE_VERSION}" > /home/runner/static/console/VERSION \
    && chown -R runner:runner /home/runner/static/console

USER 10000
WORKDIR /home/runner

ENV NPM_CONFIG_PREFIX=/home/runner/.npm-global
ENV NPM_CONFIG_CACHE=/home/runner/.npm
ENV PATH=$PATH:/home/runner/.npm-global/bin

RUN mkdir -p /home/runner/.npm-global/lib/node_modules /home/runner/.npm-global/bin
COPY --from=builder --chown=runner:runner /tmp/controller-pkg /home/runner/.npm-global/lib/node_modules/controller

ENV PID_BASE=/home/runner
ENV EDGEOPS_CONSOLE_PATH=/home/runner/static/console
ENV EDGEOPS_CONSOLE_VERSION=${EDGEOPS_CONSOLE_VERSION}
ENV CONTROLLER_DISTRIBUTION=${CONTROLLER_DISTRIBUTION}
ENV RBAC_API_VERSION=${RBAC_API_VERSION}

# Same location and command as `npm i -g`, but from the lockfile. --ignore-scripts skips the root
# prepare script (lint); `npm rebuild` runs the dependencies' install scripts, then the postinstall runs.
RUN cd /home/runner/.npm-global/lib/node_modules/controller && \
  npm ci --omit=dev --legacy-peer-deps --ignore-scripts && \
  npm rebuild && \
  node scripts/scripts-api.js postinstall && \
  ln -s ../lib/node_modules/controller/src/main.js /home/runner/.npm-global/bin/iofog-controller && \
  iofog-controller config dev-mode --on

RUN rm -rf /home/runner/.npm-global/lib/node_modules/controller/src/data/sqlite_files/*

COPY LICENSE /licenses/LICENSE
LABEL org.opencontainers.image.description=controller
LABEL org.opencontainers.image.source=${OCI_SOURCE_REPO}
LABEL org.opencontainers.image.licenses=EPL2.0
LABEL org.opencontainers.image.url=${IMAGE_REGISTRY}/controller
CMD [ "node", "/home/runner/.npm-global/lib/node_modules/controller/src/server.js" ]
