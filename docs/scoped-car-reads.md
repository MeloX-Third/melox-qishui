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

## Selected car account collection reads
These operations require a current pinned car session generation, including final
revalidation immediately before releasing the response. The projected account ID is
the existing host pseudonym, not a provider ID. The host must check the archive and
method-specific capability and verify arguments against the invocation.

| Method / capability | Operation | Args | Successful data |
| --- | --- | --- | --- |
| accountSummary / userLibrary | qishui.car.profile.v1 | {} | {id: lower-hex 64, displayName} |
| authenticationStatus / authentication | qishui.car.auth-status.v1 | {} | same profile; only a verified active account may be returned |
| userPlaylists / userLibrary | qishui.car.playlists.v1 | {page,pageSize} | {page,pageSize,items,hasMore,total?} |
| playlistDetail / playlists | qishui.car.playlist-detail.v1 | {id,page,pageSize} | {summary,tracks:page} |

Page and size are integers in 1..100; page echoes must match. Summary id is the requested
opaque decimal ID, and collections are never editable. Track identifiers and input order
(including duplicates) are preserved. Only authorized artwork may be projected; the
adapter further restricts it to simple HTTPS paths on p3.douyinpic.com. No credential,
media URL, or unknown response field is forwarded. An ownership mismatch, absent account,
expired grant, or invalid projection is terminal for an already-selected operation.

## Separate inactive write proposal
Only setFavorite/favorites may receive catalogMutate for qishui.car.favorite-write.v1.
It is not a read grant. Its single-use ticket must bind the exact original string track
ID and boolean action, signed-in account revision, approved archive and explicit intent.
The host must consume that ticket at most once across retries or lost responses; if it
cannot supply these guarantees it must not select this operation. Return status 200
and {id,favorite,committed:true} only for a known commit. Lost receipts, stale sessions,
denials, malformed receipts and thrown errors must never cause another dispatch or
fallback. A later caller must not infer that an unknown write failed or succeeded.
No generic write backend is installed. This proposal does not change media rights.
