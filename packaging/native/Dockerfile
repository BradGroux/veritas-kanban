FROM scratch
LABEL org.opencontainers.image.title="VERITAS native preview" \
      org.opencontainers.image.source="https://github.com/BradGroux/veritas-kanban" \
      org.opencontainers.image.revision="@SOURCE_REVISION@" \
      org.opencontainers.image.licenses="MIT" \
      io.veritas.vk.dirty-rehearsal="@DIRTY_REHEARSAL@" \
      io.veritas.vk.sha256="@BINARY_SHA256@"
COPY --chmod=0755 package/vk /usr/local/bin/vk
COPY package/LICENSE package/RUNTIME.md package/manifest.json /usr/share/veritas/
COPY package/notices/ /usr/share/veritas/notices/
COPY --chown=10001:10001 --chmod=0750 data/ /data/
USER 10001:10001
ENV PORT=7030 VERITAS_DATA=/data/workspace
EXPOSE 7030
HEALTHCHECK --interval=10s --timeout=3s --start-period=3s --retries=3 \
  CMD ["/usr/local/bin/vk", "health"]
ENTRYPOINT ["/usr/local/bin/vk"]
CMD ["serve", "--task-preview", "--container", "--data", "/data/workspace"]
