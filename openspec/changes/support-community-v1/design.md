## Design

Use separate v1 and v2 API paths selected at connection validation. Only a v2 users/me 404 selects v1; existing saved connections default to v2. Normalize v1 fields at the client boundary so worker consumers remain unchanged. A single bounded request budget and deadline cover project enumeration and project item pages, and incomplete scans report partial without claiming global ordering. Assigned items with missing or unrecognized state remain visible as unknown; known closed states are excluded.

Alternatives: v1 for every server would regress v2, while guessing based on response shape risks downgrading on authentication or malformed responses. Neither fits the existing connection contract.
