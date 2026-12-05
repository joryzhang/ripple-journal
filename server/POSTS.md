# Article storage and public reader

The same server serves the private editor and a public reader. `APP_ORIGIN` is the editor origin; `PUBLIC_ORIGIN` is the reader origin. The deployment example uses `https://editor.example.org` and `https://reader.example.org` respectively. When `PUBLIC_ORIGIN` is configured, the server compares the request's exact `Host` with those configured origins, including any explicit nondefault port. `X-Forwarded-Host` never selects a mode. Unknown hosts receive 404; `/healthz` remains available for the container's loopback health probe.

The public host never accepts login, music or editing requests. A valid editor session cookie does not grant extra access there. `/login`, `/write`, private API routes, editor/music/login JavaScript chunks and the build manifest receive 404. The reader serves `/`, `/notes`, `/about`, `/post/:id`, images, fonts, its favicon and a manifest-derived asset allowlist. The allowlist includes static reader dependencies and the Markdown lazy entry; it excludes editor and music lazy entries.

## Storage

`POSTS_FILE` points to the persistent JSON file; it defaults to `.local/posts.json` for local development. Production mounts a private writable directory and sets `/var/lib/ripple-posts/posts.json`. One server process owns this file. Mutations run through one queue, write a sibling temporary file with mode 0600, then atomically rename it over the target. State changes become visible only after persistence succeeds.

The file contains `{version:1|2,posts:Post[],deleted:string[]}`. `deleted` records article IDs removed by an explicit delete. Saving a private post upgrades the store to version 2, which requires a visibility-aware server release. Keep the store version and volume when rolling back. A missing file is initialized from `server/seed-posts.json`. Invalid or unreadable stores fail startup and are never replaced with defaults.

A post contains these required fields:

```ts
type Post = {
  id: string
  title: string
  excerpt: string
  content: string
  category: '生活随笔' | '设计思考' | '技术手记' | '读书笔记'
  date: string // valid calendar date, YYYY-MM-DD
  image: string
  published: boolean
  visibility: 'public' | 'private'
  revision?: number // assigned by the server
}
```

IDs use ASCII letters, digits, `_` and `-`, beginning with a letter or digit, up to 160 characters. Titles are nonblank and at most 300 characters; excerpts are at most 2,000; Markdown content at most 1,048,576; image URLs at most 7,340,032. An image can be empty, a same-origin absolute path, an HTTPS URL without embedded credentials, or a base64 PNG/JPEG/GIF/WebP/AVIF data URL. SVG data URLs, protocol-relative URLs, script URLs, whitespace and backslashes in URLs are rejected.

There are at most 1,000 posts, 50,000 deleted IDs and 64 MiB of serialized storage. JSON request bodies are limited to 24 MiB. Validation errors do not alter stored data.

## HTTP contract

`GET /api/site` returns `{mode:'admin'|'public',publicOrigin:string|null}` without login. The editor requires its existing session for every article endpoint. Every editor mutation also requires an `Origin` matching the editor or a configured editor alias. A missing session returns 401; a disallowed mutation origin returns 403. Public requests can read only published articles. Public non-GET article requests return 404 before any handler or body processing.

Errors retain the existing `{error:{code,message}}` format. Post responses use `Cache-Control: no-store`, so visibility changes take effect on the next read. Public reads require a published post with public visibility. Older records default to public, and edits from older clients that omit `visibility` keep the post's saved value.

Uploaded images are accessible to authenticated editors. Anonymous reads require a reference from at least one publicly visible post. Public image requests revalidate on each read, and authenticated image responses use `private, no-store`. Copies someone previously downloaded or cached under the old policy may remain available in their browser. Externally hosted images are subject to their own host's access rules.

| Endpoint                           | Request                             | Success                                              |
| ---------------------------------- | ----------------------------------- | ---------------------------------------------------- |
| `GET /api/posts?offset=0&limit=30` | Optional offset and limit           | 200 `{items:Post[],hasMore:boolean,nextOffset:number | null}` |
| `GET /api/posts/:id`               | No body                             | 200 `{post:Post}` with `ETag: "<revision>"`          |
| `PUT /api/posts/:id`               | JSON `Post`; body ID must match URL | 200 `{post:Post}` with the resulting ETag            |
| `DELETE /api/posts/:id`            | No body                             | 204; repeat deletion remains 204                     |
| `POST /api/posts/import`           | JSON `{posts:Post[]}`               | 200 `{imported:number}`                              |

List limits are 1–100, default 30. Offset is a nonnegative integer of at most seven decimal digits. Pagination uses the stored article order; new PUT-created posts appear first and imported posts append. Concurrent insertions can shift later offsets. Clients should deduplicate IDs while loading multiple pages. `nextOffset` is null when there are no more items. An unpublished or nonexistent ID on the public host returns 404 without exposing whether a draft exists.

## Concurrent edits and deletion

Newly seeded examples have revision 0. Every explicit save produces the next revision; new explicit articles begin at 1. Clients should send `If-Match: "<revision>"` with PUT or DELETE after loading a post. A stale version returns 412 `POST_CHANGED`, leaving storage unchanged. `If-Match: *` requires a currently existing post. An absent header allows an unconditional mutation for compatibility; the first-party editor sends the loaded revision.

To create a new article without replacing an existing ID, PUT supports `If-None-Match: *`. If the ID already exists, it returns 412 and leaves its fields and revision unchanged. The check runs inside the serialized write transaction, so concurrent creators cannot overwrite each other. Other `If-None-Match` values, use on DELETE, or combining it with `If-Match` returns 400. A client saving an old local draft without a revision should first GET that ID: adopt its revision only if all article fields match; otherwise retain the local draft under a new ID. After a GET 404, use `If-None-Match: *` for the creation request.

DELETE records the ID even if it was already missing. Repeating DELETE for an already deleted ID returns 204 even with its former `If-Match` value. Import never resurrects a deleted ID. An explicit PUT without an old `If-Match` can intentionally create that ID again and removes its deletion marker.

## Migrating old browser content

The authenticated editor can import its existing `ripple.posts.v1` localStorage articles after login. Import runs atomically and is safe to retry. It adds missing IDs, skips deleted IDs and never overwrites a saved revision 1 or later.

One exception preserves edits made in the old browser-only editor: an import item without a `revision` can replace a still untouched revision-0 seeded example with the same ID. That replacement becomes revision 1, so later retries or another browser cannot overwrite it. An imported item that already has a revision cannot replace a seeded example. The client should retain its old browser backup until import and subsequent server reads have succeeded. Server persistence makes subsequent saves and deletions visible to the public host and other devices.
