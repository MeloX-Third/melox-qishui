# Candidate invocation-bound reads (not a grant)
These three optional operations are source-owned interfaces, not a new permission.
The normal v1 host does not provide catalogRead. It continues using its existing
reviewed bridge. A v2 host may inject catalogRead **only for the current invocation**
after matching the reviewed package/digest, source, method and capability, current
account/session revision when applicable, user approval, and exact invocation arguments.
There is no operation discovery, caller-provided URL, header, cookie, raw body, or media
request. The backend must independently validate the method arguments and session before
and after dispatch; a plugin's local validation does not establish trust.

| Method / capability | Operation ID | Bound arguments | Sanitized data (status 200) |
| --- | --- | --- | --- |
| search / search | qishui.car.search.v1 | trimmed query (1..1024 UTF-16 units), page (1..500), pageSize (1..100) | rows (at most pageSize), boolean hasMore |
| lyrics / lyrics | qishui.car.lyrics.v1 | original decimal track id | content: plain KRC string, at most 24000 UTF-16 units; empty means no lyrics |
| isFavorite / favorites | qishui.car.favorite-state.v1 | original decimal track id, current selected car account | favorite: boolean |

IDs are nonzero decimal strings up to 32 digits. Search rows contain id, name,
artists (at most 16 name/id pairs), optional album, optional duration_ms <= 86400000,
qualityKeys, and optional, separately authorized artworkUrl. No raw provider envelope.
An empty lyrics result is terminal. Non-200 responses and transport errors are terminal
once selected; no second request through nativeCatalog or guest HTTP. Mutations, profile,
library pages, media, and permission activation are not part of these descriptors.
