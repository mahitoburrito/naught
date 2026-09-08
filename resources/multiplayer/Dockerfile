FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates curl git iptables tmux util-linux python3 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code@2.1.263 @openai/codex@0.153.4 \
    && mkdir /workspace && chown node:node /workspace
COPY proxy.cjs /opt/openui/proxy.cjs
COPY sandbox-entry.sh /opt/openui/sandbox-entry.sh
COPY codex-runner.cjs /opt/openui/codex-runner.cjs
COPY session-tools.cjs session-mcp.cjs /opt/openui/
COPY codex-permissions.cjs /opt/openui/codex-permissions.cjs
COPY codex-goal.cjs /opt/openui/codex-goal.cjs
COPY codex-requirements.toml /etc/codex/requirements.toml
RUN chmod 755 /opt/openui/sandbox-entry.sh
WORKDIR /workspace
ENTRYPOINT ["/opt/openui/sandbox-entry.sh"]
