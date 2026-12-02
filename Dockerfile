FROM mcr.microsoft.com/playwright:v1.52.0-noble

WORKDIR /workspace
ENV NODE_ENV=test

COPY package.json ./
COPY scripts ./scripts
COPY src ./src
COPY mod ./mod
COPY tests ./tests

# Mount Cookie Clicker's resources/app directory to /cc-app when running E2E inside Docker:
#   docker run --rm -v "$HOME/.local/share/Steam/steamapps/common/Cookie Clicker/resources/app:/cc-app:ro" -e CC_APP_DIR=/cc-app cookiepilot-test
CMD ["npm", "run", "test:unit"]
