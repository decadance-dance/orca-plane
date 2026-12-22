## Why

Plane Community exposes API v1 and cannot connect to the current v2-only client.

## What Changes

- Detect v1 only after a v2 user endpoint returns 404; retain v2 behavior otherwise.
- Scan v1 projects and their work items within a bounded budget, preserving partial results.
- Normalize v1 responses at the API boundary for existing list and detail consumers.

## Capabilities

### New Capabilities

### Modified Capabilities

- `plane-work-items`: support Plane Community API v1 while retaining connection safety and completeness reporting.

## Impact

The Plane API client, connection record, tests and connection documentation change. Plane remains read-only.
