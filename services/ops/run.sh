#!/bin/sh
# Railway mounts volumes as root, and `railway ssh` opens a root shell. Commands always run as an ordinary user:
#   sh /app/run.sh <command> [arguments]
set -e
mkdir -p /data
chown node:node /data
exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node \
  node --enable-source-maps /app/dist/main.js "$@"
