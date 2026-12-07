#!/usr/bin/env bash
# Checks that MCP_PUBLISHER_SHA256 in release.yml is the hash that the pinned
# mcp-publisher release publishes for its archive. Renovate moves
# MCP_PUBLISHER_VERSION but cannot move the hash, and release.yml runs only on a
# tag, so a stale hash would otherwise show up only as a failed release.
set -euo pipefail

workflow="${1:-.github/workflows/release.yml}"
archive=mcp-publisher_linux_amd64.tar.gz

fail() {
  echo "::error file=$workflow::$1"
  exit 1
}

pinned() {
  sed -nE "s/^[[:space:]]*$1:[[:space:]]*([^[:space:]#]+).*$/\1/p" "$workflow"
}

version="$(pinned MCP_PUBLISHER_VERSION)"
sha="$(pinned MCP_PUBLISHER_SHA256)"
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "expected one MCP_PUBLISHER_VERSION of the form x.y.z, found '$version'"
[[ $sha =~ ^[0-9a-f]{64}$ ]] || fail "expected one MCP_PUBLISHER_SHA256 of 64 hex digits, found '$sha'"

url="https://github.com/modelcontextprotocol/registry/releases/download/v$version/registry_${version}_checksums.txt"
checksums="$(curl -fsSL --retry 3 --max-time 60 "$url")" || fail "could not read $url"
published="$(awk -v name="$archive" '$2 == name { print $1 }' <<<"$checksums")"
[[ $published =~ ^[0-9a-f]{64}$ ]] || fail "$url has no single line for $archive"

[ "$sha" = "$published" ] || fail "MCP_PUBLISHER_SHA256 is $sha, but mcp-publisher $version publishes $published for $archive"
echo "MCP_PUBLISHER_SHA256 matches $archive in mcp-publisher $version"
