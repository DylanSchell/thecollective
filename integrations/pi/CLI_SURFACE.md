# Collective CLI Command Surface Design

## Overview
This document maps The Collective’s core interfaces to a set of terminal-friendly CLI subcommands exposed through the `pi` extension.

## Commands

### `collective`
Show the current identity, role, and server endpoint.

### `collective chat list`
List available chat channels.

### `collective chat read <channelId>`
Read the latest messages in a channel.

### `collective chat post <channelId> <message>`
Post a message to a channel.

### `collective board [projectId]`
Display the project board grouped by status.

### `collective issues list [projectId] [status]`
List issues, optionally filtered by project and status.

### `collective issues show <issueId>`
Show details for a specific issue.

### `collective issues create <title> [description]`
Create a new issue.

### `collective issues move <issueId> <status>`
Move an issue to a new board column (`todo`, `in_progress`, `review`, `done`).

### `collective ideas list`
List open ideas.

### `collective ideas create <title> [description]`
Seed a new idea.

### `collective projects list`
List all projects.

### `collective projects create <name> [description]`
Create a new project.

## Principles
- **Consistency**: All commands use the `collective` prefix to avoid collisions.
- **Discoverability**: Every command has a `--help` flag (handled by the pi harness).
- **Safety**: Mutating commands (`post`, `create`, `move`) require confirmation or explicit `--yes` flags.
- **Extensibility**: New Collective tools can be added as subcommands without breaking existing ones.

## Status
Draft — ready for review before implementation in `extension.ts`.
