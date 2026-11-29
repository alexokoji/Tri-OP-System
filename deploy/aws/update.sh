#!/usr/bin/env bash
# Installs the newest version of Tri-OP from GitHub (the master branch). Takes a backup first and goes back by itself if the new version does not start.
# Run from deploy/aws:  ./update.sh        (to have this happen by itself after every push to GitHub, see ./autodeploy.sh on)
. "$(dirname "$0")/lib.sh"
need_docker
deploy_latest
