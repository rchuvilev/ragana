#!/bin/sh
# Connects ragana to an agent.
#
# The plugin formats are fragmented: Claude Code expects
# .claude-plugin/, Codex a section in config.toml, Cursor and VS Code
# their own json files. But they all share one denominator: an MCP
# server over stdio. This script substitutes the real paths into the
# right format, because editing configs with placeholders by hand is a
# frequent source of errors.
#
#   sh install.sh claude | codex | cursor | vscode | print
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
AGENT="${1:-print}"
LAUNCH="$DIR/launcher.js"

[ -f "$LAUNCH" ] || { echo "no launcher.js next to the script"; exit 1; }

case "$AGENT" in
  claude)
    command -v claude > /dev/null 2>&1 || {
      echo "claude was not found in PATH"; exit 1; }
    claude mcp add ragana -- node "$LAUNCH" --mcp
    echo "connected to Claude Code"
    ;;

  codex)
    CFG="$HOME/.codex/config.toml"
    mkdir -p "$(dirname "$CFG")"
    # A repeat run must not produce duplicate sections
    if grep -q 'mcp_servers.ragana' "$CFG" 2> /dev/null; then
      echo "ragana is already registered in $CFG"
      exit 0
    fi
    {
      echo ''
      echo '[mcp_servers.ragana]'
      echo 'command = "node"'
      echo "args = [\"$LAUNCH\", \"--mcp\"]"
    } >> "$CFG"
    echo "added to $CFG"
    ;;

  cursor)
    mkdir -p .cursor
    cat > .cursor/mcp.json <<JSON
{
  "mcpServers": {
    "ragana": {
      "command": "node",
      "args": ["$LAUNCH", "--mcp"]
    }
  }
}
JSON
    echo ".cursor/mcp.json created"
    ;;

  vscode)
    mkdir -p .vscode
    cat > .vscode/mcp.json <<JSON
{
  "servers": {
    "ragana": {
      "type": "stdio",
      "command": "node",
      "args": ["$LAUNCH", "--mcp"]
    }
  }
}
JSON
    echo ".vscode/mcp.json created"
    ;;

  print)
    echo "The command for any MCP client:"
    echo "  node $LAUNCH --mcp"
    echo
    echo "Ready-made setups:"
    echo "  sh install.sh claude   — Claude Code"
    echo "  sh install.sh codex    — Codex CLI"
    echo "  sh install.sh cursor   — Cursor (in the current project)"
    echo "  sh install.sh vscode   — VS Code Copilot (in the current project)"
    ;;

  *)
    echo "agents: claude | codex | cursor | vscode | print"
    exit 2
    ;;
esac
