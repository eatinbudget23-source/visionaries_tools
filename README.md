# Visionaries Tools

A collection of tools for the Visionaries project.

## Claude Code MCP servers

This repository ships a project-level MCP configuration in [`.mcp.json`](.mcp.json) so that every Claude Code session opened in it has access to the same servers.

| Server   | Transport | URL                            | Purpose                                              |
|----------|-----------|--------------------------------|------------------------------------------------------|
| context7 | HTTP      | `https://mcp.context7.com/mcp` | Up-to-date documentation for libraries and frameworks |

Claude Code asks you to approve project-scoped servers the first time they load. You can check their status with:

```bash
claude mcp list
```

### Secrets

No API keys or credentials are stored in this repository. Context7 works without a key at the default rate limits. If you want higher limits, supply a key through your own environment or user-level Claude Code configuration — never commit it here.

### Cloud sessions

In Claude Code cloud sessions, the environment's network policy must allow `mcp.context7.com` for the server to connect.
