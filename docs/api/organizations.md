# Organizations API

Tenant-scoped endpoints for reading and updating an organization's name and safe workspace settings.

## Authentication & Authorization

All endpoints require a valid HS256 JWT Bearer token in the `Authorization` header:

```http
Authorization: Bearer <jwt_token>
```

- **Tenant isolation**: Every database query scopes to memberships of the authenticated user (`req.user.id`). Requests targeting an organization the user does not belong to return `404 Organization not found` to prevent cross-tenant existence or data leaks.
- **Role permissions**:
  - `GET /api/organizations/:organizationId`: Allowed for any organization member (`OWNER`, `ADMIN`, `MEMBER`).
  - `PATCH /api/organizations/:organizationId`: Allowed only for `OWNER` or `ADMIN`. Other organization roles receive `403 Forbidden`.

---

## Endpoints

### `GET /api/organizations/:organizationId`

Fetch the organization details and safe settings for a verified member.

#### Path Parameters

| Parameter | Type | Validation |
| --- | --- | --- |
| `organizationId` | `string` | Required, valid UUID |

#### Success Response (`200 OK`)

```json
{
  "success": true,
  "message": "Organization fetched successfully",
  "data": {
    "organization": {
      "id": "11111111-1111-4111-8111-111111111111",
      "name": "Acme Engineering",
      "slug": "acme-engineering",
      "settings": {
        "description": "Core engineering workspace",
        "timezone": "UTC",
        "defaultProjectVisibility": "ORGANIZATION",
        "defaultTaskPriority": "MEDIUM",
        "allowMemberProjectCreate": true,
        "allowMemberInvites": false,
        "requireTaskDueDate": false
      },
      "role": "OWNER",
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  }
}
```

---

### `PATCH /api/organizations/:organizationId`

Update the organization's `name` and/or safe `settings`. Executes atomically inside a Prisma transaction (`$transaction`) alongside an `AuditLog` entry (`ORGANIZATION_UPDATED`).

#### Path Parameters

| Parameter | Type | Validation |
| --- | --- | --- |
| `organizationId` | `string` | Required, valid UUID |

#### Request Body

At least one of `name` or `settings` must be provided. Unknown or protected top-level fields (`id`, `slug`, `createdAt`, `updatedAt`, etc.) and unknown `settings` keys are rejected with `400 Bad Request`.

| Field | Type | Rules |
| --- | --- | --- |
| `name` | `string` (optional) | Trimmed; 2–100 characters; no control characters (`\r`, `\n`, `\0`) |
| `settings` | `object` (optional) | Must include at least one whitelisted safe setting key |

##### Safe `settings` Fields

| Key | Type | Allowed Values / Rules |
| --- | --- | --- |
| `description` | `string \| null` | Trimmed, max 500 characters, or `null` to clear |
| `timezone` | `string` | Valid IANA time zone (e.g. `"UTC"`, `"Asia/Kolkata"`, `"America/New_York"`), max 64 chars |
| `defaultProjectVisibility` | `string` | `"PRIVATE"` or `"ORGANIZATION"` |
| `defaultTaskPriority` | `string` | `"LOW"`, `"MEDIUM"`, `"HIGH"`, or `"URGENT"` |
| `allowMemberProjectCreate` | `boolean` | `true` or `false` |
| `allowMemberInvites` | `boolean` | `true` or `false` |
| `requireTaskDueDate` | `boolean` | `true` or `false` |

Partial updates to `settings` merge with the organization's existing safe settings rather than overwriting omitted keys.

#### Example Request

```bash
curl -X PATCH http://localhost:5000/api/organizations/11111111-1111-4111-8111-111111111111 \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Acme Platform",
    "settings": {
      "timezone": "Asia/Kolkata",
      "allowMemberInvites": true
    }
  }'
```

#### Success Response (`200 OK`)

```json
{
  "success": true,
  "message": "Organization updated successfully",
  "data": {
    "organization": {
      "id": "11111111-1111-4111-8111-111111111111",
      "name": "Acme Platform",
      "slug": "acme-engineering",
      "settings": {
        "description": "Core engineering workspace",
        "timezone": "Asia/Kolkata",
        "defaultProjectVisibility": "ORGANIZATION",
        "defaultTaskPriority": "MEDIUM",
        "allowMemberProjectCreate": true,
        "allowMemberInvites": true,
        "requireTaskDueDate": false
      },
      "role": "OWNER",
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-02T12:00:00.000Z"
    }
  }
}
```

#### Error Responses

| Status | Cause | Example Body |
| --- | --- | --- |
| `400` | Invalid UUID, empty body, invalid field value, or disallowed/unknown field | `{"success":false,"message":"Validation failed","errors":[{"field":"name","message":"name must be at least 2 characters"}]}` |
| `401` | Missing, malformed, invalid, or expired Bearer JWT | `{"success":false,"message":"Authentication required"}` |
| `403` | Authenticated member does not have `OWNER` or `ADMIN` role | `{"success":false,"message":"Only organization OWNER or ADMIN can update organization settings"}` |
| `404` | Organization does not exist or caller is not a member of that tenant | `{"success":false,"message":"Organization not found"}` |
