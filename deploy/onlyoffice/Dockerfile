# Build only the paired Word JavaScript bundles from the matching public SDK.
# Keep the document converter, services, fonts and startup script from this image.
FROM onlyoffice/documentserver:10.0.0.1@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3 AS sdk-build

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build
COPY Dockerfile build-sdk.py README.md .dockerignore compose.yaml healthcheck.sh /build/recipe/
COPY patches/math-autocorrect-cursor.patch /build/recipe/patches/math-autocorrect-cursor.patch
RUN python3 /build/recipe/build-sdk.py --work-dir /build/sdkjs --output-dir /build/output

FROM onlyoffice/documentserver:10.0.0.1@sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3

LABEL org.opencontainers.image.title="ThoughtDAG document service with a source-built math correction" \
    org.opencontainers.image.source="https://github.com/linerrrrrrr/thoughtdag" \
    org.opencontainers.image.base.name="onlyoffice/documentserver:10.0.0.1" \
    org.opencontainers.image.base.digest="sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3" \
    org.thoughtdag.sdkjs.revision="3679e0375a758d7dc59d31337a45461be3525ed8" \
    org.thoughtdag.sdkjs.source="/sdkjs/word/thoughtdag-sdkjs-source.tar.gz"

COPY --from=sdk-build /build/output/word/ /var/www/onlyoffice/documentserver/sdkjs/word/
