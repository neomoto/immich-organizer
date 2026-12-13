# Application dependencies and native tools are unchanged from this exact base.
# Compile server/dist and web/build from the same commit before building this image.
FROM ghcr.io/immich-app/immich-server:v3.3.6@sha256:e1981983b1c13f6024b57d72e7ecae3342eed1581201ab09fb248932d86c593a
COPY server/dist /usr/src/app/server/dist
COPY web/build /build/www
ARG SOURCE_COMMIT
ARG VERSION=0.1.0-alpha.5
LABEL org.opencontainers.image.source="https://github.com/neomoto/immich-organizer" \
      org.opencontainers.image.revision="${SOURCE_COMMIT}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
ENV IMMICH_REPOSITORY=neomoto/immich-organizer \
    IMMICH_REPOSITORY_URL=https://github.com/neomoto/immich-organizer \
    IMMICH_SOURCE_COMMIT=${SOURCE_COMMIT} \
    IMMICH_SOURCE_URL=https://github.com/neomoto/immich-organizer/commit/${SOURCE_COMMIT}
