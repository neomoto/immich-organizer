# Immich, redesigned around an intelligent family photo library

## Current scope update

The user prioritizes desktop web and uses the native client for mobile.
Do not spend further time on mobile-web layout or mobile visual testing.
Preserve the mobile code already present. Native client compatibility remains required.
This update overrides the mobile-web work and verification items in the original plan below.

## Product direction

Create a complete responsive web experience: photo-first, warm, and simple enough for everyday family use. Keep Immich’s storage, accounts, uploads, mobile compatibility, and sharing foundation; rebuild the main web interface and integrate AI throughout it.

Private libraries remain separate. Family members collaborate through shared albums, and relatives can view public album links without accounts. One administrator configures the shared AI provider and key.

## The experience

- **Photos:** chronological, virtualized photo grid with a compact row of memories and event highlights. Preserve date navigation, selection, uploads, favorites, Live Photos, and video playback. Loading the library never waits for an LLM.
- **Search:** one natural-language search field with editable filter chips and visual results. Support requests such as “beach photos from summer 2018,” follow-up refinements, and saving selected results to an album.
- **Collections:** bring albums, detected events, people, and places together. AI-created collections start private. Suggested titles and groupings are editable; unresolved dates remain visibly approximate.
- **Sharing:** simplify album invitations, viewer/editor permissions, and public links. Show who can access an album before sharing. Guest pages use the same gallery design and respect existing upload, download, and metadata permissions.
- **Activity:** a clear inbox for suggestions, completed work, and tasks in progress. Each task links to its photos and distinguishes discovery from analysis. Show actual processed counts, failures, and quota waits, with pause/resume controls.
- **Keeper everywhere:** a persistent desktop side panel and mobile full-screen sheet. Carry the current photo, selected items, album, or search into chat. Responses can contain clickable photo groups, proposed changes, and task cards. Conversations and background tasks survive navigation and browser closure.
- **Photo details:** combine existing metadata with AI captions, OCR, objects, and date/place evidence. Show provenance and uncertainty, plus before/after review, correction, dismissal, field locks, and undo.

Desktop navigation uses Photos, Search, Collections, Sharing, and Activity. Mobile uses the same five destinations in bottom navigation; Keeper remains a global action. Existing deep links and secondary library tools remain reachable.

Visual direction: warm off-white surfaces, charcoal text, muted sage accents, generous spacing, restrained rounded corners, and a matching dark theme. Photographs supply the color. Reuse the existing viewer and timeline mechanics beneath the new presentation.

## Intelligence and backend changes

- **Whole-library search:** add an authenticated search bridge combining native Immich metadata/CLIP results with cached Organizer metadata. Search must work beyond the 200-item pilot without triggering image analysis. Deduplicate results, paginate consistently, and show editable query interpretation. Fall back to ordinary search when the provider is unavailable.
- **Permission-aware results:** validate album access explicitly. Apply native owner/partner permissions to photo results; attach private AI evidence only for its owner. Hidden Live Photo companions never appear independently. Public-link guests receive album browsing, without access to private Keeper/search context.
- **Separate enrichment from edits:** replace the broad automatic switch with explicit policy. AI observations, private groupings, and background enrichment may run automatically after pilot approval. Date/GPS corrections, canonical description/tag changes, cleanup, and sharing require review. Migration preserves the current paused state.
- **Durable suggestions:** add revision-bound suggestions with pending, accepted, dismissed, and stale states. Acceptance rechecks ownership, locks, and current values, then uses the existing change journal and conflict-aware undo. Dismissed suggestions stay dismissed until their underlying evidence changes.
- **Accurate task reporting:** persist task-to-asset membership so progress and completion refer to that task’s actual scope. Reuse the existing resumable worker, registered tools, daily limits, and two provider slots. Render typed result cards through approved UI components.
- **Admin AI settings:** provide provider selection, endpoint/model settings, a write-only key field, connection testing, and usage controls. Support Z.ai Coding Plan’s text/Vision MCP split and the direct compatible API. Encrypt saved credentials; return only configured status. Saved admin settings override environment defaults, with an explicit reset to those defaults.
- **Additive interfaces:** extend the authenticated Organizer API for search, suggestions, activity, contextual Keeper messages, and admin provider configuration. Preserve existing Immich API contracts and native-app behavior.

## Implementation and rollout

1. Finish the verified alpha.5 preview repair: reconcile the 26 hidden companion queue entries, replenish the read-only pilot to 200 visible assets, and verify previews before resuming it.
2. Implement shared design tokens, navigation, Photos, and the contextual Keeper shell in the Mac hot-reload environment.
3. Deliver whole-library search, Collections/Sharing, Activity/review, and admin AI setup as complete working flows.
4. Integrate and validate, publish the source and matching images on GitHub, then deploy through the existing backed-up Compose workflow.

Use Luna max subagents with explicit ownership for frontend experience, intelligence/API behavior, and integration tests. The root agent coordinates contracts, reviews, and release validation.

The Mac development frontend continues using the NAS API for visual evaluation. Automated mutation tests use the isolated synthetic stack. Frontend hot reload does not deploy backend changes.

## Acceptance criteria

- A family member can browse, search, open a photo, create/share an album, and inspect AI findings without entering the old Organizer dashboard.
- Search finds authorized assets outside the pilot and remains useful with AI unavailable.
- AI-generated enrichment appears without silently changing dates, coordinates, or sharing.
- Suggestions support safe acceptance, dismissal, stale-state handling, and conflict-aware undo.
- Tasks continue after navigation/restarts; progress and completion links remain accurate.
- Test with two family accounts and a guest link, including revoked access and private evidence boundaries.
- Verify keyboard navigation, focus restoration, touch targets, reduced motion, light/dark themes, and desktop/phone layouts.
- Preserve fast large-library scrolling, working uploads, thumbnails, Live Photos, and video playback.

Native app redesign and a unified family-owned library are outside this release. The existing native apps remain compatible.
