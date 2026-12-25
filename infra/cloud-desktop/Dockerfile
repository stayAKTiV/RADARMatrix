FROM codercom/code-server:latest

USER root

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git \
  && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
  && apt-get install -y --no-install-recommends nodejs \
  && npm install --global npm@latest \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /workspace \
  && chown -R coder:coder /workspace /home/coder

USER coder

WORKDIR /workspace
