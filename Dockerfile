# Stdio MCP container for OpenBacklot (used by MCP directories such as Glama for inspection).
FROM node:22-slim

WORKDIR /app

COPY package.json LICENSE ./
COPY bin ./bin
COPY apps ./apps
COPY packages ./packages
COPY skills ./skills
COPY extensions ./extensions

RUN mkdir -p /tmp/openbacklot-home && chown -R node:node /app /tmp/openbacklot-home

USER node

ENV OPENBACKLOT_HOME=/tmp/openbacklot-home

ENTRYPOINT ["sh", "-c", "if [ -z \"$OPENBACKLOT_TOKEN\" ]; then OPENBACKLOT_TOKEN=$(node --no-warnings -e \"import { openWorkspace } from './apps/service/workspace.js'; process.stdout.write(openWorkspace().addHost('glama'));\"); export OPENBACKLOT_TOKEN; fi; exec node --no-warnings bin/openbacklot.js mcp"]
