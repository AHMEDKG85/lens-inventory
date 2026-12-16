import test, { after, before, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'lens-inventory-rules-test';
const rules = readFileSync('firestore.rules', 'utf8');

let testEnv: RulesTestEnvironment;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
});

async function seedUserAInventory() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();
    await setDoc(doc(db, 'inventories', 'userA'), {
      ownerId: 'userA',
      saleMode: true,
      lowThresholds: { minus: 2, plus: 2, mix: 2 },
      sheetOrder: ['minus', 'plus', 'mix'],
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'inventories', 'userA', 'sheets', 'minus'), {
      ownerId: 'userA',
      sheetId: 'minus',
      name: '(-) B-N',
      rows: ['plano', '0.25', '0.50'],
      cols: ['plano', '0.25'],
      quantities: { '0.25|0.25': 4 },
      createdAt: now,
      updatedAt: now,
    });
  });
}

function userAContext(emailVerified = true) {
  return testEnv.authenticatedContext('userA', { email_verified: emailVerified });
}

function userBContext(emailVerified = true) {
  return testEnv.authenticatedContext('userB', { email_verified: emailVerified });
}

test('1. Unauthenticated read/write is denied', async () => {
  await seedUserAInventory();
  const anonDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonDb, 'inventories', 'userA')));
  await assertFails(
    setDoc(doc(anonDb, 'inventories', 'userA'), {
      ownerId: 'userA',
      saleMode: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
});

test('2. Unverified email account cannot create or read inventory', async () => {
  const unverifiedDb = userAContext(false).firestore();
  await assertFails(
    setDoc(doc(unverifiedDb, 'inventories', 'userA'), {
      ownerId: 'userA',
      saleMode: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
});

test('3. Cross-tenant read and list are denied', async () => {
  await seedUserAInventory();
  const userBDb = userBContext().firestore();
  await assertFails(getDoc(doc(userBDb, 'inventories', 'userA')));
  await assertFails(getDocs(collection(userBDb, 'inventories', 'userA', 'sales')));
});

test('4 & 5. Identity spoofing and path-owner mismatch are denied', async () => {
  await seedUserAInventory();
  const userBDb = userBContext().firestore();
  await assertFails(
    setDoc(doc(userBDb, 'inventories', 'userB', 'sheets', 'minus'), {
      ownerId: 'userA',
      sheetId: 'minus',
      name: '(-) B-N',
      rows: ['plano'],
      cols: ['plano'],
      quantities: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
  await assertFails(
    setDoc(doc(userBDb, 'inventories', 'userA', 'sheets', 'plus'), {
      ownerId: 'userB',
      sheetId: 'plus',
      name: '(+) B-N',
      rows: ['plano'],
      cols: ['plano'],
      quantities: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );
});

test('6 & 7. Shadow field injection on create and update is denied', async () => {
  await seedUserAInventory();
  const userADb = userAContext().firestore();
  const userBDb = userBContext().firestore();

  await assertFails(
    setDoc(doc(userBDb, 'inventories', 'userB'), {
      ownerId: 'userB',
      saleMode: true,
      isAdmin: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(
    updateDoc(doc(userADb, 'inventories', 'userA', 'sheets', 'minus'), {
      ownerId: 'userB',
      updatedAt: serverTimestamp(),
    }),
  );
});

test('8. Reserved sheet IDs including cloud, qr, audit, and invalid chars are denied', async () => {
  await seedUserAInventory();
  const userADb = userAContext().firestore();
  for (const reserved of ['fin', 'search', 'stats', 'cloud', 'qr', 'audit', 'bad$sheet']) {
    await assertFails(
      setDoc(doc(userADb, 'inventories', 'userA', 'sheets', reserved), {
        ownerId: 'userA',
        sheetId: reserved,
        name: 'Reserved',
        rows: ['plano'],
        cols: ['plano'],
        quantities: {},
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  }
});

test('9. ID poisoning and >128 char doc IDs are denied', async () => {
  await seedUserAInventory();
  const userADb = userAContext().firestore();
  await assertFails(
    setDoc(doc(userADb, 'inventories', 'userA', 'finished', 'bad.id$chars'), {
      ownerId: 'userA',
      sheetId: 'minus',
      sph: '1.00',
      cyl: '0.25',
      recordedAtMs: Date.now(),
      createdAt: serverTimestamp(),
    }),
  );
  await assertFails(
    setDoc(doc(userADb, 'inventories', 'userA', 'finished', 'x'.repeat(129)), {
      ownerId: 'userA',
      sheetId: 'minus',
      sph: '1.00',
      cyl: '0.25',
      recordedAtMs: Date.now(),
      createdAt: serverTimestamp(),
    }),
  );
});

test('10 & 11. Array overflow and timestamp forgery are denied', async () => {
  await seedUserAInventory();
  const userADb = userAContext().firestore();

  const tooManyRows = Array.from({ length: 101 }, (_, i) => `${i}.00`);
  await assertFails(
    updateDoc(doc(userADb, 'inventories', 'userA', 'sheets', 'minus'), {
      rows: tooManyRows,
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(
    setDoc(doc(userADb, 'inventories', 'userA', 'sales', 'sale_forged'), {
      ownerId: 'userA',
      sheetId: 'minus',
      sph: '0.25',
      cyl: '0.25',
      qty: 1,
      kind: 'sale',
      recordedAtMs: Date.now(),
      createdAt: Timestamp.fromMillis(100000),
    }),
  );
});

test('12. Sale record validation accepts valid movement kinds and rejects zero/negative/invalid kind', async () => {
  await seedUserAInventory();
  const userADb = userAContext().firestore();

  await assertSucceeds(
    setDoc(doc(userADb, 'inventories', 'userA', 'sales', 'sale_valid_1'), {
      ownerId: 'userA',
      sheetId: 'minus',
      sph: '0.25',
      cyl: '0.25',
      qty: 2,
      kind: 'sale',
      recordedAtMs: Date.now(),
      createdAt: serverTimestamp(),
    }),
  );

  await assertFails(
    setDoc(doc(userADb, 'inventories', 'userA', 'sales', 'sale_zero'), {
      ownerId: 'userA',
      sheetId: 'minus',
      sph: '0.25',
      cyl: '0.25',
      qty: 0,
      kind: 'sale',
      recordedAtMs: Date.now(),
      createdAt: serverTimestamp(),
    }),
  );

  await assertFails(
    setDoc(doc(userADb, 'inventories', 'userA', 'sales', 'sale_bad_kind'), {
      ownerId: 'userA',
      sheetId: 'minus',
      sph: '0.25',
      cyl: '0.25',
      qty: 1,
      kind: 'invalid_kind',
      recordedAtMs: Date.now(),
      createdAt: serverTimestamp(),
    }),
  );
});

test('monthlySummaries and audits subcollections enforce ownership, format, and immutability', async () => {
  await seedUserAInventory();
  const userADb = userAContext().firestore();

  await assertSucceeds(
    setDoc(doc(userADb, 'inventories', 'userA', 'monthlySummaries', '2026-10'), {
      ownerId: 'userA',
      yearMonth: '2026-10',
      totalSoldUnits: 12,
      returnUnits: 1,
      distinctSoldCount: 4,
      bySheet: { minus: 8, plus: 4 },
      updatedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(deleteDoc(doc(userADb, 'inventories', 'userA', 'monthlySummaries', '2026-10')));
  await assertFails(
    setDoc(doc(userADb, 'inventories', 'userA', 'monthlySummaries', 'bad-month'), {
      ownerId: 'userA',
      yearMonth: 'bad-month',
      totalSoldUnits: 0,
      distinctSoldCount: 0,
      bySheet: {},
      updatedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertSucceeds(
    setDoc(doc(userADb, 'inventories', 'userA', 'audits', 'audit_1'), {
      ownerId: 'userA',
      auditId: 'audit_1',
      sheetId: 'minus',
      sheetName: '(-) B-N',
      status: 'in_progress',
      counts: { '0.25|0.25': 3 },
      variancesCount: 1,
      appliedToStock: false,
      startedAtMs: Date.now(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertSucceeds(
    updateDoc(doc(userADb, 'inventories', 'userA', 'audits', 'audit_1'), {
      status: 'completed',
      appliedToStock: true,
      completedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    }),
  );

  await assertFails(
    updateDoc(doc(userADb, 'inventories', 'userA', 'audits', 'audit_1'), {
      sheetId: 'plus',
      updatedAt: serverTimestamp(),
    }),
  );
});
