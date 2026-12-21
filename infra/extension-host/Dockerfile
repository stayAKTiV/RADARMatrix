FROM codercom/code-server:latest

USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates jq \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

COPY scripts/extension-host-entrypoint.sh /usr/local/bin/radarmatrix-extension-host
RUN chmod 0755 /usr/local/bin/radarmatrix-extension-host \
  && mkdir -p /workspace /var/lib/radarmatrix/vsix /home/coder/.local/share/code-server/extensions \
  && chown -R coder:coder /workspace /var/lib/radarmatrix /home/coder

USER coder
WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/radarmatrix-extension-host"]
