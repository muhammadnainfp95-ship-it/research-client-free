# Security Specification — ProspectFlow

## 1. Data Invariants
1. Every `Campaign` document belongs strictly to `ownerId == request.auth.uid` and can only be read, listed, updated, or deleted by its verified owner.
2. Every `Prospect` and `OutreachLog` subcollection document requires its parent `Campaign` document to exist and belong to `request.auth.uid` (Master Gate), and must contain matching `ownerId` and `campaignId`.
3. Client-submitted timestamps are never trusted: `createdAt` and `updatedAt` must equal `request.time` on creation, and `createdAt` and `ownerId` are immutable on updates.
4. Prospect PII (`email`, `contactName`, `replySnippet`) is isolated inside owner-gated campaign subcollections and cannot be listed without `resource.data.ownerId == request.auth.uid`.
5. Terminal state locking: once a prospect's `status` is `'archived'`, no further updates are permitted.
6. `OutreachLog` records are append-only (`update` and `delete` are denied).
7. `UserProfile` documents at `/users/{userId}` strictly isolate PII (`email`) to `request.auth.uid == userId`; collection `list` is denied.
8. `ChatSession` documents belong strictly to `ownerId == request.auth.uid`, and `ChatMessage` subcollection writes enforce Master Gate checks on parent `/chatSessions/{sessionId}`.
9. `ChatMessage` records are append-only (`update` is denied).
10. `KnowledgeItem` records belong strictly to `ownerId == request.auth.uid` with bounded `embedding` list size (`<= 4096`) and numeric first-element guard.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Identity Spoofing on Campaign Create**: `{ ownerId: "other-uid", ... }` -> Denied (`ownerId != request.auth.uid`).
2. **Shadow Field Injection on Campaign Create**: `{ ..., isAdmin: true }` -> Denied (`keys().hasOnly(...)` rejects unknown key).
3. **Unverified Email Bypass**: User token has `email_verified: false` -> Denied (`isVerifiedUser()` fails).
4. **Oversized String Exhaustion**: `{ companyName: "A".repeat(5000), ... }` -> Denied (`size() <= 160`).
5. **Path ID Poisoning**: Document ID `"invalid id with spaces and /"` -> Denied (`isValidId()` regex rejects).
6. **Client-Forged Timestamp**: `{ createdAt: Timestamp(2020-01-01), ... }` -> Denied (`createdAt != request.time`).
7. **Orphaned Subcollection Write**: Creating `/campaigns/nonexistent/prospects/p1` -> Denied (Master Gate `exists(...)` fails).
8. **Cross-Campaign Spoofing**: Creating prospect in `/campaigns/c1/prospects/p1` with `campaignId: "c2"` -> Denied (`data.campaignId == campaignId`).
9. **Immutable Owner Tampering**: Updating `campaigns/c1` changing `ownerId` -> Denied (`affectedKeys().hasOnly(...)` & `incoming().ownerId == existing().ownerId`).
10. **Terminal State Mutation**: Updating a prospect whose existing `status == "archived"` -> Denied (`existing().status != 'archived'`).
11. **Value Poisoning on Update**: Updating prospect `emailBody` with a 20KB string or boolean -> Denied (`isValidProspect` checks string type and `<= 4000`).
12. **Blanket List Query Scraping**: Calling `collection(db, "campaigns")` without `where("ownerId", "==", uid)` -> Denied (`allow list` checks `resource.data.ownerId == request.auth.uid`).
