# Security Specification: Optical Lens Inventory

## 1. Data Invariants
1. **Strict Ownership**: Every document in `/inventories/{inventoryId}` and its subcollections (`sheets`, `finished`, `sales`, `barcodes`) belongs strictly to the authenticated, email-verified user whose `uid` equals both `inventoryId` and `ownerId`.
2. **Immutable Identity**: `ownerId` and `createdAt` can never be changed after document creation.
3. **Master Gate Relational Sync**: Subcollection writes (`sheets`, `finished`, `sales`, `barcodes`) verify parent `/inventories/{inventoryId}` ownership via `existsAfter`/`getAfter` (allowing atomic initial batch creation) or `get`.
4. **Strict Schema & Bounds**:
   - All document IDs match `^[a-zA-Z0-9_\-]+$` and are `<= 128` characters.
   - `sheetId` matches `^[a-zA-Z0-9_\-]+$` (`1..64` chars) and cannot collide with reserved navigation IDs (`'fin'`, `'search'`, `'stats'`, `'cloud'`).
   - Core sheets (`'minus'`, `'plus'`, `'mix'`) cannot be deleted; user-created custom sheets can be deleted by their verified owner.
   - `sheetOrder` (when present) and `lowThresholds` maps are bounded to `1..30` entries.
   - `rows` and `cols` arrays are bounded to `1..100` items with string elements `1..20` chars.
   - `quantities` is a native Firestore map bounded to `<= 2500` entries.
   - `sales.qty` is a positive integer (`>= 1 && <= 100000`).
5. **Temporal Integrity**: `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
6. **Zero Shadow Fields**: `keys().hasAll(...) && keys().hasOnly(...)` on create and `affectedKeys().hasOnly(...)` on update block all unmodeled fields.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Read/Write**: `auth = null` attempting `get` or `set` on `/inventories/userA` -> `PERMISSION_DENIED`.
2. **Unverified Emailspoof**: `auth = { uid: 'userA', token: { email_verified: false } }` creating `/inventories/userA` -> `PERMISSION_DENIED`.
3. **Cross-Tenant Read**: `userB` attempting `get` or `list` on `/inventories/userA/sales` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: `userB` creating `/inventories/userB/sheets/minus` with `ownerId: 'userA'` -> `PERMISSION_DENIED`.
5. **Path-Owner Mismatch**: `userB` creating `/inventories/userA/sheets/minus` with `ownerId: 'userB'` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection**: `userA` creating `/inventories/userA` with extra field `isAdmin: true` -> `PERMISSION_DENIED`.
7. **Update-Gap Shadow Field**: `userA` updating `/inventories/userA/sheets/minus` with `ownerId: 'userB'` or `injected: 123` -> `PERMISSION_DENIED`.
8. **Reserved/Invalid Sheet ID**: `userA` creating `/inventories/userA/sheets/cloud` or `/inventories/userA/sheets/bad$sheet` -> `PERMISSION_DENIED`.
9. **ID Poisoning**: `userA` creating `/inventories/userA/finished/bad.id$with*chars` or >128-char ID -> `PERMISSION_DENIED`.
10. **Array Overflow (Denial of Wallet)**: `userA` setting `rows` with 101 elements or `sheetOrder` with 31 elements -> `PERMISSION_DENIED`.
11. **Timestamp Forgery**: `userA` setting `createdAt` to a client-chosen past date instead of `request.time` -> `PERMISSION_DENIED`.
12. **Negative/Zero Sale Quantity**: `userA` creating a sale record with `qty: 0` or `qty: -5` or `qty: "ten"` -> `PERMISSION_DENIED`.
