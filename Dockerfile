# The recipe Docker follows to build the StorageBin image.

# 1. Start from an official image with Node.js 22 on Debian 13 ("trixie").
#    A newer base so the compiled parts of bcrypt and sqlite3 can load.
FROM node:22-trixie-slim

# 2. Work inside /app in the container
WORKDIR /app

# 3. Copy only the package files first and install libraries.
#    Docker caches this step, so it only reruns when package.json changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# 4. Copy the rest of the StorageBin code, owned by the "node" user
#    so it can read the files after we switch to that user below
COPY --chown=node:node . .

# 5. StorageBin listens on port 3000
EXPOSE 3000

# 6. Run as the built-in "node" user, not root (least privilege)
USER node

# 7. The command that starts StorageBin
CMD ["node", "index.js"]
