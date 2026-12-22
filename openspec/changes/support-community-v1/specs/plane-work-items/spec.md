## MODIFIED Requirements

### Requirement: Connect to a Plane workspace
The plugin SHALL connect to one Plane workspace, given a server (Plane Cloud by default, or a self-hosted URL), a workspace slug and a personal access token. It SHALL validate them against the server before it saves anything. It SHALL support Plane API v2 and Community API v1, choosing v1 automatically only when the v2 users/me endpoint returns 404.

#### Scenario: Successful connect
- **WHEN** the user submits a valid server, slug and token
- **THEN** the plugin shows the connected user and workspace, and loads the list of open items

#### Scenario: Invalid token
- **WHEN** the server answers the validation request with 401
- **THEN** the plugin saves nothing and shows that the token is invalid

#### Scenario: Unknown workspace
- **WHEN** the server answers the list request for the slug with 404
- **THEN** the plugin saves nothing and shows that the workspace was not found

#### Scenario: Server without API v2
- **WHEN** the v2 users/me endpoint returns 404 and the server serves Plane API v1
- **THEN** the plugin validates and uses API v1 for the connection

#### Scenario: Other v2 errors
- **WHEN** the v2 users/me endpoint fails for any reason other than a 404
- **THEN** the plugin does not fall back to v1

## ADDED Requirements

### Requirement: Bound Community API scans
The plugin SHALL enumerate non-archived v1 projects and their work items within a bounded request and deadline budget, filter locally for the connected assignee and open state groups, and sort loaded items by descending update time. Items with missing or unrecognized state details SHALL remain visible as unknown. A scan that cannot enumerate every page SHALL be reported as partial and SHALL NOT claim to contain the globally newest items.

#### Scenario: Scan budget exhausted
- **WHEN** project or item pages remain after the scan budget is exhausted
- **THEN** loaded items are reported as partial without a claim of global ordering
