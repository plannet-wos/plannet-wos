/**
 * Hierarchy-matrix tests for firestore.rules' accounts/alliances/states rules — the
 * multi-state rollout plan's "Verification" section, made executable.
 *
 * Run against the Firestore emulator only (no real project touched):
 *   npx firebase-tools emulators:exec --only firestore "node scripts/test-rules.mjs"
 *
 * Uses @firebase/rules-unit-testing's fake authenticated contexts, so the Auth emulator
 * isn't needed for this — rules only ever read `request.auth.uid`, which this library can
 * fabricate directly.
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, collection, query, where, getDocs } from 'firebase/firestore';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

const testEnv = await initializeTestEnvironment({
  projectId: 'demo-tal-coordinator',
  firestore: { rules, host: '127.0.0.1', port: 8080 },
});

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    console.error(err.message ?? err);
    process.exitCode = 1;
  }
}

// --- seed fixtures, bypassing rules entirely ---
await testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  const accounts = {
    super1: { uid: 'super1', email: 's@x.com', role: 'superadmin', rank: 0, status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'sa-3038': { uid: 'sa-3038', email: 'sa3038@x.com', role: 'state_admin', rank: 1, stateId: '3038', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'sa-9999': { uid: 'sa-9999', email: 'sa9999@x.com', role: 'state_admin', rank: 1, stateId: '9999', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'r5-eagle': { uid: 'r5-eagle', email: 'r5eagle@x.com', role: 'r5', rank: 2, stateId: '3038', allianceId: '3038-eagle', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'r5-wolf': { uid: 'r5-wolf', email: 'r5wolf@x.com', role: 'r5', rank: 2, stateId: '3038', allianceId: '3038-wolf', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'r5-pending-3038': { uid: 'r5-pending-3038', email: 'r5pending@x.com', role: 'r5', rank: 2, stateId: '3038', allianceId: '3038-bear', status: 'pending', mfaEnrolled: true, requestedAt: 1 },
    'r4-pending-nomfa': { uid: 'r4-pending-nomfa', email: 'r4nomfa@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-eagle', status: 'pending', mfaEnrolled: false, requestedAt: 1 },
    'r4-pending-mfa': { uid: 'r4-pending-mfa', email: 'r4mfa@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-eagle', status: 'pending', mfaEnrolled: true, requestedAt: 1 },
    'r4-active': { uid: 'r4-active', email: 'r4active@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-eagle', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'r4-active-2': { uid: 'r4-active-2', email: 'r4active2@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-eagle', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    // A state_admin who ALSO personally leads an alliance (allianceId set on their own
    // state_admin account) — the "most state admins are also their alliance's R5" case.
    'sa-falcon-leader': { uid: 'sa-falcon-leader', email: 'sfl@x.com', role: 'state_admin', rank: 1, stateId: '3038', allianceId: '3038-falcon', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'r4-falcon-pending': { uid: 'r4-falcon-pending', email: 'r4falcon@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-falcon', status: 'pending', mfaEnrolled: true, requestedAt: 1 },
    'r4-falcon-active': { uid: 'r4-falcon-active', email: 'r4falconactive@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-falcon', status: 'active', mfaEnrolled: true, requestedAt: 1 },
    // A state_admin who is an R4 (not the R5) of their alliance — see Account.allianceRank.
    'sa-r4-falcon': { uid: 'sa-r4-falcon', email: 'sar4@x.com', role: 'state_admin', rank: 1, stateId: '3038', allianceId: '3038-falcon', allianceRank: 3, status: 'active', mfaEnrolled: true, requestedAt: 1 },
    'r5-pending-3038b': { uid: 'r5-pending-3038b', email: 'r5pendingb@x.com', role: 'r5', rank: 2, stateId: '3038', allianceId: '3038-hawk', status: 'pending', mfaEnrolled: true, requestedAt: 1 },
  };
  for (const [uid, data] of Object.entries(accounts)) {
    await setDoc(doc(db, `accounts/${uid}`), data);
  }
  await setDoc(doc(db, 'alliances/3038-eagle'), {
    id: '3038-eagle', stateId: '3038', slug: 'eagle', name: 'Eagle', createdAt: 1,
  });
});

// --- accounts: create (self-signup) ---
await check('candidate can create their own pending r5 request', async () => {
  const db = testEnv.authenticatedContext('newr5').firestore();
  await assertSucceeds(setDoc(doc(db, 'accounts/newr5'), {
    uid: 'newr5', email: 'new@x.com', role: 'r5', rank: 2, stateId: '3038', allianceId: '3038-eagle',
    status: 'pending', mfaEnrolled: false, requestedAt: Date.now(),
  }));
});

await check('candidate cannot self-request superadmin (rank 0)', async () => {
  const db = testEnv.authenticatedContext('sneaky').firestore();
  await assertFails(setDoc(doc(db, 'accounts/sneaky'), {
    uid: 'sneaky', email: 's@x.com', role: 'superadmin', rank: 0,
    status: 'pending', mfaEnrolled: false, requestedAt: Date.now(),
  }));
});

await check('candidate cannot claim mfaEnrolled true at signup time', async () => {
  const db = testEnv.authenticatedContext('cheater').firestore();
  await assertFails(setDoc(doc(db, 'accounts/cheater'), {
    uid: 'cheater', email: 'c@x.com', role: 'r4', rank: 3, stateId: '3038', allianceId: '3038-eagle',
    status: 'pending', mfaEnrolled: true, requestedAt: Date.now(),
  }));
});

// --- accounts: candidate's own mfaEnrolled flip ---
await check('candidate can flip their own mfaEnrolled while pending', async () => {
  const db = testEnv.authenticatedContext('r4-pending-nomfa').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-pending-nomfa'), { mfaEnrolled: true }));
  // restore for later tests expecting it false
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-pending-nomfa'), { mfaEnrolled: false }, { merge: true }));
});

await check('candidate cannot self-approve (flip status) alongside mfaEnrolled', async () => {
  const db = testEnv.authenticatedContext('r4-pending-mfa').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r4-pending-mfa'), { mfaEnrolled: true, status: 'active' }));
});

// --- accounts: approval hierarchy ---
await check('superadmin approves a state_admin-scoped R5 pending request', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-pending-3038'), {
    status: 'active', approvedBy: 'sa-3038', approvedAt: Date.now(),
  }));
});

await check('state_admin of a DIFFERENT state cannot approve that R5 request', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-pending-3038'), { status: 'pending' }, { merge: true }));
  const db = testEnv.authenticatedContext('sa-9999').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-pending-3038'), {
    status: 'active', approvedBy: 'sa-9999', approvedAt: Date.now(),
  }));
});

await check('R5 approves an R4 pending request in its OWN alliance (mfa already true)', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-pending-mfa'), {
    status: 'active', approvedBy: 'r5-eagle', approvedAt: Date.now(),
  }));
});

await check('R5 CAN approve an R4 request that has not enrolled TOTP yet — the approver knowingly accepts that risk, rules do not force TOTP', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-pending-nomfa'), {
    status: 'active', approvedBy: 'r5-eagle', approvedAt: Date.now(),
  }));
});

await check('R5 cannot approve/revoke an R4 in a DIFFERENT alliance', async () => {
  const db = testEnv.authenticatedContext('r5-wolf').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r4-active'), { status: 'suspended' }));
});

await check('R4 cannot manage anyone, not even another R4', async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r4-active-2'), { status: 'suspended' }));
});

// --- accounts: state_admin who also leads an alliance (allianceId set on their own account) ---
await check("state_admin who also leads an alliance approves an R4 pending request in THAT alliance", async () => {
  const db = testEnv.authenticatedContext('sa-falcon-leader').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-falcon-pending'), {
    status: 'active', approvedBy: 'sa-falcon-leader', approvedAt: Date.now(),
  }));
});

await check("the same state_admin CAN also manage an R4 in a DIFFERENT alliance in their state — R4 administration is state-wide now, not limited to the one alliance they personally lead", async () => {
  const db = testEnv.authenticatedContext('sa-falcon-leader').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-active'), { status: 'suspended' }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-active'), { status: 'active' }, { merge: true }));
});

await check("a PLAIN state_admin (no allianceId) CAN manage an R4 anywhere in their state — approving/revoking any alliance's R4s is a state-wide escalation path, unrelated to personally leading that alliance", async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-falcon-active'), { status: 'suspended' }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-falcon-active'), { status: 'active' }, { merge: true }));
});

await check('a PLAIN state_admin (no allianceId) approves a pending R4 request in an alliance they do NOT lead', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-falcon-pending'), {
    status: 'active', approvedBy: 'sa-3038', approvedAt: Date.now(),
  }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-falcon-pending'), { status: 'pending', approvedBy: deleteField(), approvedAt: deleteField() }, { merge: true }));
});

await check("state_admin who also leads an alliance still approves R5 requests state-wide, unaffected — R5 administration was never alliance-restricted", async () => {
  const db = testEnv.authenticatedContext('sa-falcon-leader').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-pending-3038b'), {
    status: 'active', approvedBy: 'sa-falcon-leader', approvedAt: Date.now(),
  }));
});

// --- accounts: editing an active subordinate's rank/scope (not just status) ---
await check('state_admin reassigns an active R5 to a DIFFERENT alliance in their state, staying R5', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-wolf'), {
    role: 'r5', rank: 2, allianceId: '3038-eagle',
  }));
  // restore for later tests expecting it in 3038-wolf
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-wolf'), { allianceId: '3038-wolf' }, { merge: true }));
});

await check("state_admin CAN demote an R5 to R4 of an alliance they DON'T themselves lead — state-wide R4 scope again", async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-wolf'), {
    role: 'r4', rank: 3, allianceId: '3038-wolf',
  }));
  // restore for later tests expecting r5-wolf still an R5
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-wolf'), { role: 'r5', rank: 2, allianceId: '3038-wolf' }, { merge: true }));
});

await check('state_admin demotes an R5 to R4 of the ONE alliance they themselves lead', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-temp'), {
      uid: 'r5-temp', email: 'r5temp@x.com', role: 'r5', rank: 2, stateId: '3038',
      allianceId: '3038-falcon', status: 'active', mfaEnrolled: true, requestedAt: 1,
    }));
  const db = testEnv.authenticatedContext('sa-falcon-leader').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-temp'), {
    role: 'r4', rank: 3, allianceId: '3038-falcon',
  }));
});

await check("superadmin reassigns an active state_admin to also lead an alliance (grants R5-equivalent for it)", async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/sa-9999'), {
    role: 'state_admin', rank: 1, allianceId: '9999-hq',
  }));
});

// --- accounts: a manager overwriting a subordinate's nickname (superadmin.ts/state-admin.ts's
// edit form) — rides the same manager branch as rank/alliance reassignment above, see
// AccountsService.updateRole()'s doc comment. ---
await check("state_admin overwrites an active R5's nickname (rank/alliance carried through unchanged)", async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-wolf'), {
    role: 'r5', rank: 2, allianceId: '3038-wolf', nickname: 'WolfBoss',
  }));
});

await check("an R5 overwrites their OWN R4's nickname — this is the one thing left for an R5 to meaningfully edit on their own R4 (rank/alliance are both forced unchanged by sameScope())", async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-active'), {
    role: 'r4', rank: 3, allianceId: '3038-eagle', nickname: 'EagleFour',
  }));
  // restore for later ballot tests expecting r4-active to have no nickname
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-active'), { nickname: deleteField() }, { merge: true }));
});

await check("an R5 CANNOT touch a DIFFERENT alliance's R4 nickname — same out-of-scope denial as any other field on that branch", async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r4-falcon-active'), {
    role: 'r4', rank: 3, allianceId: '3038-falcon', nickname: 'Sneaky',
  }));
});

await check('a manager cannot push an over-30-character nickname onto their subordinate', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-wolf'), {
    role: 'r5', rank: 2, allianceId: '3038-wolf', nickname: 'x'.repeat(31),
  }));
});

// --- accounts: activeForState$'s list query (superadmin's state-management drill-down) ---
// A `list` query's rule check needs a concrete value for every field the rule compares
// against — `resource.data.rank` here — for EVERY document that could possibly match. A
// query with no `where()` clause on `rank` at all leaves the rules engine unable to bind a
// value for it and throws "Null value error" on `myRank() < resource.data.rank`, denying
// the whole query outright (confirmed against the real emulator — this exact shape reliably
// fails). That failure was the actual cause of the "dead dropdown" bug reported live: the
// errored Observable feeding AccountsService.activeForState$() aborts the toSignal() it
// backs, which throws on every later read of that signal from the drill-down table's still-
// mounted template bindings — corrupting the SAME change-detection pass that's also standing
// up the edit form's freshly-created mat-selects. See activeForState$()'s doc comment.
await check("superadmin's activeForState$ query WITHOUT a rank filter is denied outright (this is the shape that broke the state cockpit's drill-down)", async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertFails(getDocs(query(
    collection(db, 'accounts'),
    where('stateId', '==', '3038'),
    where('status', '==', 'active'),
  )));
});

await check('superadmin lists every active account in a state (state, r5, r4) once the query names a concrete rank range — the actual activeForState$ shape', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  const snap = await assertSucceeds(getDocs(query(
    collection(db, 'accounts'),
    where('stateId', '==', '3038'),
    where('status', '==', 'active'),
    where('rank', 'in', [1, 2, 3]),
  )));
  assert.ok(snap.docs.length > 0, 'expected at least one active 3038 account back');
});

// --- accounts: state_admin's R5 queue (state-admin.ts's "Pending R5 requests"/"Active R5s") ---
// Same "Null value error" failure class as activeForState$ above, hit by a DIFFERENT caller:
// pendingForApprover$/activeManagedBy$ infer scope from the TARGET rank's own natural scope
// (SCOPE_BY_RANK[R5] === 'alliance'), which is right for "R5 approves R4" but wrong for
// "state_admin approves R5" — a state_admin's reach over R5s is state-wide, and the approver
// object passed has no allianceId at all, so neither clause used to get added: the query ended
// up with only a rank filter, and a state_admin caller's sameScope() branch needs stateId bound
// to reason about it. Confirmed live: every state_admin's R5 queue silently showed empty.
// pendingR5ForState$/activeR5ForState$ fix this the same way pendingR4ForState$ already did.
await check("state_admin's R5 queue query WITHOUT a stateId filter is denied outright (the shape pendingForApprover$({rank: STATE_ADMIN, stateId}) used to produce)", async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(getDocs(query(
    collection(db, 'accounts'),
    where('rank', '==', 2),
    where('status', '==', 'pending'),
  )));
});

await check('state_admin lists pending/active R5s once the query is scoped by stateId — the actual pendingR5ForState$/activeR5ForState$ shape', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  const pendingSnap = await assertSucceeds(getDocs(query(
    collection(db, 'accounts'),
    where('stateId', '==', '3038'),
    where('rank', '==', 2),
    where('status', '==', 'pending'),
  )));
  assert.ok(pendingSnap.docs.length > 0, 'expected at least one pending R5 in state 3038');
  const activeSnap = await assertSucceeds(getDocs(query(
    collection(db, 'accounts'),
    where('stateId', '==', '3038'),
    where('rank', '==', 2),
    where('status', '==', 'active'),
  )));
  assert.ok(activeSnap.docs.length > 0, 'expected at least one active R5 in state 3038');
});

// --- accounts: state_admin reading a PEER state_admin (state-admin.ts's "Active R5s" list
// merging in a self-tagged fellow state_admin — see AccountsService.stateAdminAlliesForState$()
// and sameScope()'s doc comment: this is READ-only, sameScope() itself is deliberately
// unchanged, so a state_admin still can never WRITE to a peer's account). ---
await check('state_admin reads a fellow state_admin in their OWN state (needed to spot one who self-tagged as also leading an alliance)', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(getDoc(doc(db, 'accounts/sa-falcon-leader')));
});

await check('state_admin CANNOT read a state_admin of a DIFFERENT state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(getDoc(doc(db, 'accounts/sa-9999')));
});

await check("state_admin CANNOT edit a peer state_admin (the new read clause is read-only — sameScope() still excludes same-rank targets)", async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/sa-falcon-leader'), { allianceId: '3038-hawk' }));
});

await check('state_admin lists active state_admins in their OWN state, filtering client-side for self-tagged alliance leaders — the actual stateAdminAlliesForState$ shape', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  const snap = await assertSucceeds(getDocs(query(
    collection(db, 'accounts'),
    where('stateId', '==', '3038'),
    where('rank', '==', 1),
    where('status', '==', 'active'),
  )));
  const uids = snap.docs.map((d) => d.id);
  assert.ok(uids.includes('sa-falcon-leader'), 'expected sa-falcon-leader (self-tagged) in the result');
  assert.ok(uids.includes('sa-3038'), 'expected the caller\'s own doc in the result too');
});

// --- accounts: self-service email sync (profile.ts, after verifyBeforeUpdateEmail) ---
await check("account owner syncs their own email to what Firebase Auth's ID token already claims", async () => {
  const db = testEnv.authenticatedContext('r5-eagle', { email: 'newr5eagle@x.com' }).firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-eagle'), { email: 'newr5eagle@x.com' }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-eagle'), { email: 'r5eagle@x.com' }, { merge: true }));
});

await check("account owner CANNOT set their email to something the ID token doesn't actually claim", async () => {
  const db = testEnv.authenticatedContext('r5-eagle', { email: 'r5eagle@x.com' }).firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { email: 'someone-elses@x.com' }));
});

await check('account owner cannot piggyback other field changes onto the self-email-sync clause', async () => {
  const db = testEnv.authenticatedContext('r5-eagle', { email: 'newr5eagle2@x.com' }).firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { email: 'newr5eagle2@x.com', rank: 0 }));
});

// --- accounts: self-service "I also lead this alliance" tag (profile.ts) ---
await check('superadmin self-tags as also leading any alliance — purely a display tag', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/super1'), { allianceId: '9999-hq' }));
});

await check('superadmin clears their own alliance tag', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/super1'), { allianceId: deleteField() }));
});

await check('state_admin self-tags as leading an alliance in their OWN state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/sa-3038'), { allianceId: '3038-eagle' }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/sa-3038'), { allianceId: deleteField() }, { merge: true }));
});

await check("state_admin CANNOT self-tag as leading an alliance in a DIFFERENT state", async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/sa-3038'), { allianceId: '9999-hq' }));
});

await check('state_admin self-tags as an R4 (not R5) of an alliance in their own state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/sa-3038'), { allianceId: '3038-eagle', allianceRank: 3 }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/sa-3038'), { allianceId: deleteField(), allianceRank: deleteField() }, { merge: true }));
});

await check('state_admin can switch their own alliance rank from R5 to R4 without changing alliance', async () => {
  const db = testEnv.authenticatedContext('sa-falcon-leader').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/sa-falcon-leader'), { allianceRank: 3 }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/sa-falcon-leader'), { allianceRank: deleteField() }, { merge: true }));
});

await check('state_admin CANNOT self-tag an alliance rank other than R5/R4 (e.g. 1 or 0)', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/sa-3038'), { allianceId: '3038-eagle', allianceRank: 1 }));
  await assertFails(updateDoc(doc(db, 'accounts/sa-3038'), { allianceId: '3038-eagle', allianceRank: 0 }));
});

await check('R5 CANNOT self-set allianceRank — only superadmin/state_admin have one', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { allianceRank: 3 }));
});

await check('state_admin signup request may carry allianceRank R4', async () => {
  const db = testEnv.authenticatedContext('newsar4').firestore();
  await assertSucceeds(setDoc(doc(db, 'accounts/newsar4'), {
    uid: 'newsar4', email: 'nsa@x.com', role: 'state_admin', rank: 1, stateId: '3038', allianceId: '3038-eagle', allianceRank: 3,
    status: 'pending', mfaEnrolled: false, requestedAt: Date.now(),
  }));
});

await check('signup request CANNOT carry an allianceRank outside R5/R4', async () => {
  const db = testEnv.authenticatedContext('newsabad').firestore();
  await assertFails(setDoc(doc(db, 'accounts/newsabad'), {
    uid: 'newsabad', email: 'nsb@x.com', role: 'state_admin', rank: 1, stateId: '3038', allianceId: '3038-eagle', allianceRank: 1,
    status: 'pending', mfaEnrolled: false, requestedAt: Date.now(),
  }));
});

await check('R5 cannot self-edit their own allianceId at all — theirs is a real permission scope, not a display tag', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { allianceId: '3038-wolf' }));
});

// --- accounts: self-service display nickname (profile.ts) ---
await check('any signed-in account sets their own nickname, even one still pending', async () => {
  const db = testEnv.authenticatedContext('r4-pending-mfa').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r4-pending-mfa'), { nickname: 'Foo' }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-pending-mfa'), { nickname: deleteField() }, { merge: true }));
});

await check('an account cannot set someone ELSE\'s nickname', async () => {
  const db = testEnv.authenticatedContext('r5-wolf').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { nickname: 'Sneaky' }));
});

await check('setting a nickname cannot piggyback other field changes', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { nickname: 'Foo', rank: 0 }));
});

await check('a nickname over 30 characters is rejected', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'accounts/r5-eagle'), { nickname: 'x'.repeat(31) }));
});

await check('clearing a nickname (empty string) is allowed', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-eagle'), { nickname: '' }));
});

await check('R5 cannot create/manage alliances (rank too low)', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(setDoc(doc(db, 'alliances/3038-newone'), {
    id: '3038-newone', stateId: '3038', slug: 'newone', name: 'New One', createdAt: Date.now(),
  }));
});

// --- alliances: state scoping ---
await check('state_admin creates an alliance in their OWN state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'alliances/3038-newone'), {
    id: '3038-newone', stateId: '3038', slug: 'newone', name: 'New One', createdAt: Date.now(),
  }));
});

await check('state_admin cannot create an alliance in a DIFFERENT state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'alliances/9999-sneaky'), {
    id: '9999-sneaky', stateId: '9999', slug: 'sneaky', name: 'Sneaky', createdAt: Date.now(),
  }));
});

// --- states: superadmin only ---
await check('superadmin can register a new state', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(setDoc(doc(db, 'states/4001'), { id: '4001', createdAt: Date.now() }));
});

await check('state_admin cannot register a new state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'states/4002'), { id: '4002', createdAt: Date.now() }));
});

// --- svs_forms: state_admin-or-above, scoped to their own state ---
await check('superadmin can create an svs_forms round for a state', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_forms/round1'), {
    stateId: '3038', highestFcLevel: 8, battleDate: '2026-09-05',
    submissionsOpenAt: 1, submissionsCloseAt: 2,
  }));
});

await check('state_admin can create an svs_forms round for their OWN state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_forms/round2'), {
    stateId: '3038', highestFcLevel: 8, battleDate: '2026-09-05',
    submissionsOpenAt: 1, submissionsCloseAt: 2,
  }));
});

await check('state_admin cannot create an svs_forms round for a DIFFERENT state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'svs_forms/round3'), {
    stateId: '9999', highestFcLevel: 8, battleDate: '2026-09-05',
    submissionsOpenAt: 1, submissionsCloseAt: 2,
  }));
});

await check('R5 cannot create an svs_forms round at all (below state_admin)', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(setDoc(doc(db, 'svs_forms/round4'), {
    stateId: '3038', highestFcLevel: 8, battleDate: '2026-09-05',
    submissionsOpenAt: 1, submissionsCloseAt: 2,
  }));
});

await check('state_admin can delete an svs_forms round in their OWN state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'svs_forms/round2')));
});

// --- alliances: the narrow R4/R5 operational-fields carve-out (foundry-planner's admin-dashboard) ---
await check("R5 can update their OWN alliance's battle-time fields", async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(updateDoc(doc(db, 'alliances/3038-eagle'), { finalTimeL1: '20:00', finalTimeL2: '21:00' }));
});

await check("R4 can update their OWN alliance's finalTime field too — same carve-out, not just R5", async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertSucceeds(updateDoc(doc(db, 'alliances/3038-eagle'), { finalTime: '20:00' }));
});

await check('R5 cannot rename their alliance through the operational-fields carve-out', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'alliances/3038-eagle'), { name: 'Renamed' }));
});

await check("R5 cannot set the state-event `type` field through the operational-fields carve-out — only state_admin/superadmin mint those, at creation", async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'alliances/3038-eagle'), { type: 'state_event' }));
});

await check('state_admin can create a state-event shell alliance in their own state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'alliances/3038-s38'), {
    id: '3038-s38', stateId: '3038', slug: 's38', name: 'S38 Foundry Event',
    type: 'state_event', createdAt: Date.now(),
  }));
});

await check("R5 of a DIFFERENT alliance cannot touch eagle's battle times", async () => {
  const db = testEnv.authenticatedContext('r5-wolf').firestore();
  await assertFails(updateDoc(doc(db, 'alliances/3038-eagle'), { finalTimeL1: '22:00' }));
});

// --- multiple accounts sharing a rank+scope (explicitly requested: shared roles) ---
await check('superadmin can approve a SECOND state_admin for a state that already has one', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/sa-3038-second'), {
      uid: 'sa-3038-second', email: 'sa3038b@x.com', role: 'state_admin', rank: 1, stateId: '3038',
      status: 'pending', mfaEnrolled: true, requestedAt: 1,
    }));
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/sa-3038-second'), {
    status: 'active', approvedBy: 'super1', approvedAt: Date.now(),
  }));
  // both state admins for 3038 stay independently active and equally able to act.
  const db2 = testEnv.authenticatedContext('sa-3038-second').firestore();
  await assertSucceeds(setDoc(doc(db2, 'alliances/3038-second-admin-check'), {
    id: '3038-second-admin-check', stateId: '3038', slug: 'second-admin-check', name: 'Check', createdAt: 1,
  }));
});

await check('a state_admin can approve a SECOND R5 for an alliance that already has one', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-eagle-second'), {
      uid: 'r5-eagle-second', email: 'r5eagle2@x.com', role: 'r5', rank: 2, stateId: '3038', allianceId: '3038-eagle',
      status: 'pending', mfaEnrolled: true, requestedAt: 1,
    }));
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'accounts/r5-eagle-second'), {
    status: 'active', approvedBy: 'sa-3038', approvedAt: Date.now(),
  }));
  // both R5s for eagle stay independently able to approve/revoke that alliance's R4s.
  const db2 = testEnv.authenticatedContext('r5-eagle-second').firestore();
  await assertSucceeds(updateDoc(doc(db2, 'accounts/r4-active-2'), { status: 'suspended' }));
});

// --- nap_votes: R5-and-up create, scoped to their own state ---
await check('R5 creates a vote for their OWN state', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_votes/vote-open'), {
    stateId: '3038', question: 'Attack Bear alliance? ⚔️', options: [{ id: 'a', text: 'Yes 👍' }, { id: 'b', text: 'No 👎' }],
    optionIds: ['a', 'b'], choiceMode: 'single', voteScope: 'alliance', deadline: Date.now() + 3600_000,
    createdBy: 'r5-eagle', createdByEmail: 'r5eagle@x.com', createdAt: Date.now(), hidden: false,
  }));
});

await check('R4 cannot create a vote (below R5)', async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(setDoc(doc(db, 'nap_votes/vote-r4-attempt'), {
    stateId: '3038', question: 'Sneaky?', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
    optionIds: ['a', 'b'], choiceMode: 'single', voteScope: 'alliance', deadline: Date.now() + 3600_000,
    createdBy: 'r4-active', createdByEmail: 'r4active@x.com', createdAt: Date.now(), hidden: false,
  }));
});

await check('state_admin cannot create a vote for a DIFFERENT state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'nap_votes/vote-wrong-state'), {
    stateId: '9999', question: 'Cross-state?', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
    optionIds: ['a', 'b'], choiceMode: 'single', voteScope: 'r5_only', deadline: Date.now() + 3600_000,
    createdBy: 'sa-3038', createdByEmail: 'sa3038@x.com', createdAt: Date.now(), hidden: false,
  }));
});

await check('a vote needs at least 2 options and a future deadline', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(setDoc(doc(db, 'nap_votes/vote-one-option'), {
    stateId: '3038', question: 'Only one?', options: [{ id: 'a', text: 'Yes' }],
    optionIds: ['a'], choiceMode: 'single', voteScope: 'alliance', deadline: Date.now() + 3600_000,
    createdBy: 'r5-eagle', createdByEmail: 'r5eagle@x.com', createdAt: Date.now(), hidden: false,
  }));
  await assertFails(setDoc(doc(db, 'nap_votes/vote-past-deadline'), {
    stateId: '3038', question: 'Already closed?', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
    optionIds: ['a', 'b'], choiceMode: 'single', voteScope: 'alliance', deadline: Date.now() - 1000,
    createdBy: 'r5-eagle', createdByEmail: 'r5eagle@x.com', createdAt: Date.now(), hidden: false,
  }));
});

// --- nap_ballots: casting, eligibility, deadline ---
await check("alliance-vote ballot: R4 CAN vote (voteScope 'alliance'), denormalized fields must match their own account", async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-open_r4-active'), {
    voteId: 'vote-open', uid: 'r4-active', email: 'r4active@x.com', nickname: '', rank: 3, allianceId: '3038-eagle', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("R4 cannot claim someone else's allianceId on their ballot", async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_r4-active-spoof'), {
    voteId: 'vote-open', uid: 'r4-active', email: 'r4active@x.com', nickname: '', rank: 3, allianceId: '3038-wolf', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("a ballot's nickname must match the caster's own account nickname (denormalized, not free text)", async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_r4-active'), {
    voteId: 'vote-open', uid: 'r4-active', email: 'r4active@x.com', nickname: 'Not my real nickname', rank: 3, allianceId: '3038-eagle', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check('a ballot correctly reflects a real self-chosen nickname once one is set', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-active'), { nickname: 'Foo' }, { merge: true }));
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-open_r4-active'), {
    voteId: 'vote-open', uid: 'r4-active', email: 'r4active@x.com', nickname: 'Foo', rank: 3, allianceId: '3038-eagle', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r4-active'), { nickname: deleteField() }, { merge: true }));
});

await check('a ballot cannot select an option that is not one of the vote\'s optionIds', async () => {
  const db = testEnv.authenticatedContext('r5-wolf').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_r5-wolf'), {
    voteId: 'vote-open', uid: 'r5-wolf', email: 'r5wolf@x.com', nickname: '', rank: 2, allianceId: '3038-wolf', allianceRank: 2,
    selections: ['not-a-real-option'], votedAt: Date.now(),
  }));
});

await check('a single-choice ballot cannot select more than one option', async () => {
  const db = testEnv.authenticatedContext('r5-wolf').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_r5-wolf'), {
    voteId: 'vote-open', uid: 'r5-wolf', email: 'r5wolf@x.com', nickname: '', rank: 2, allianceId: '3038-wolf', allianceRank: 2,
    selections: ['a', 'b'], votedAt: Date.now(),
  }));
});

await check('a voter can change their mind before the deadline — re-casting overwrites their ballot', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-open_r5-eagle'), {
    voteId: 'vote-open', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-open_r5-eagle'), {
    voteId: 'vote-open', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['b'], votedAt: Date.now(),
  }));
});

await check('a voter cannot cast a ballot in someone else\'s name', async () => {
  const db = testEnv.authenticatedContext('r5-wolf').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_r5-eagle'), {
    voteId: 'vote-open', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("'r5_only' vote rejects an R4 ballot even though they belong to an alliance in-state", async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'nap_votes/vote-r5-only'), {
      stateId: '3038', question: 'R5 council only', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
      optionIds: ['a', 'b'], choiceMode: 'single', voteScope: 'r5_only', deadline: Date.now() + 3600_000,
      createdBy: 'sa-3038', createdByEmail: 'sa3038@x.com', createdAt: Date.now(), hidden: false,
    }));
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-r5-only_r4-active'), {
    voteId: 'vote-r5-only', uid: 'r4-active', email: 'r4active@x.com', nickname: '', rank: 3, allianceId: '3038-eagle', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("'r5_only' vote accepts an R5 ballot", async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-r5-only_r5-eagle'), {
    voteId: 'vote-r5-only', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("'r5_only' vote accepts a state_admin who's self-tagged as leading an alliance — same R5-equivalent standing that tag already grants elsewhere (state-admin.ts's R4 queue)", async () => {
  const db = testEnv.authenticatedContext('sa-falcon-leader').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-r5-only_sa-falcon-leader'), {
    voteId: 'vote-r5-only', uid: 'sa-falcon-leader', email: 'sfl@x.com', nickname: '', rank: 1, allianceId: '3038-falcon', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("'r5_only' vote accepts a superadmin who's self-tagged as leading an alliance — even though a superadmin's own account has no stateId at all (this was the actual bug reported live: a superadmin who's also HOC's R5 couldn't vote on anything)", async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/super1'), { allianceId: '3038-eagle' }, { merge: true }));
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-r5-only_super1'), {
    voteId: 'vote-r5-only', uid: 'super1', email: 's@x.com', nickname: '', rank: 0, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check('the same self-tagged superadmin can also vote on an ALLIANCE-scope vote', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-open_super1'), {
    voteId: 'vote-open', uid: 'super1', email: 's@x.com', nickname: '', rank: 0, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
  // restore super1's alliance tag to cleared, matching what later tests expect.
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/super1'), { allianceId: deleteField() }, { merge: true }));
});

await check('a plain superadmin (no alliance tag) still cannot vote on an r5_only vote — no alliance to be the R5 of', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-r5-only_super1-plain'), {
    voteId: 'vote-r5-only', uid: 'super1', email: 's@x.com', nickname: '', rank: 0, allianceId: '', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check('a plain state_admin with no allianceId cannot vote on an alliance-scope vote', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_sa-3038'), {
    voteId: 'vote-open', uid: 'sa-3038', email: 'sa3038@x.com', nickname: '', rank: 1, allianceId: '', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check('votes stop accepting ballots once the deadline has passed', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'nap_votes/vote-closed'), {
      stateId: '3038', question: 'Already over', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
      optionIds: ['a', 'b'], choiceMode: 'single', voteScope: 'alliance', deadline: Date.now() - 1000,
      createdBy: 'r5-eagle', createdByEmail: 'r5eagle@x.com', createdAt: Date.now() - 5000, hidden: false,
    }));
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-closed_r5-eagle'), {
    voteId: 'vote-closed', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

// --- nap_ballots: nickname-only sync on an EXISTING ballot, even once its vote has closed —
// AccountsService.setOwnNickname()/updateRole() push a changed nickname onto every ballot the
// account has ever cast (see NapService.syncNicknameOnBallots()'s doc comment), so a nickname
// change doesn't leave old votes stuck showing a stale name/"Unnamed" forever. ---
await check("the voter themselves refreshes their OWN ballot's nickname on an ALREADY-CLOSED vote — the whole point of this carve-out", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'nap_ballots/vote-closed_r5-eagle'), {
      voteId: 'vote-closed', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle', allianceRank: 2,
      selections: ['a'], votedAt: Date.now() - 4000,
    });
    // the account's nickname changed FIRST (e.g. via profile.ts) -- the ballot is catching up.
    await setDoc(doc(ctx.firestore(), 'accounts/r5-eagle'), { nickname: 'EagleNow' }, { merge: true });
  });
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertSucceeds(updateDoc(doc(db, 'nap_ballots/vote-closed_r5-eagle'), { nickname: 'EagleNow' }));
});

await check("the nickname-only sync branch can't be used to piggyback OTHER changes onto a closed ballot", async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'nap_ballots/vote-closed_r5-eagle'), { nickname: 'Sneaky', selections: ['b'] }));
});

await check("a state_admin (their manager) can ALSO refresh r5-eagle's closed-ballot nickname, matching r5-eagle's CURRENT account nickname", async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-eagle'), { nickname: 'RenamedByManager' }, { merge: true }));
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'nap_ballots/vote-closed_r5-eagle'), { nickname: 'RenamedByManager' }));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/r5-eagle'), { nickname: deleteField() }, { merge: true }));
});

await check("an unrelated account (out of scope) CANNOT refresh someone else's ballot nickname", async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(updateDoc(doc(db, 'nap_ballots/vote-closed_r5-eagle'), { nickname: 'Sneaky' }));
});

// --- nap_votes: hide/delete is state_admin+ only, never the R5 creator ---
await check('the R5 who created a vote cannot hide or delete it themselves', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: true }));
  await assertFails(deleteDoc(doc(db, 'nap_votes/vote-open')));
});

await check('state_admin hides and unhides a vote in their own state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: true }));
  await assertSucceeds(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: false }));
});

await check('state_admin cannot piggyback other field changes onto the hidden toggle', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: true, question: 'Rewritten' }));
});

await check('a DIFFERENT state\'s state_admin cannot hide or delete this vote', async () => {
  const db = testEnv.authenticatedContext('sa-9999').firestore();
  await assertFails(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: true }));
  await assertFails(deleteDoc(doc(db, 'nap_votes/vote-open')));
});

// --- nap_ballots: a state_admin who is an R4 (allianceRank 3) of their alliance ---
await check("'r5_only' vote rejects a state_admin who is their alliance's R4", async () => {
  const db = testEnv.authenticatedContext('sa-r4-falcon').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-r5-only_sa-r4-falcon'), {
    voteId: 'vote-r5-only', uid: 'sa-r4-falcon', email: 'sar4@x.com', nickname: '', rank: 1, allianceId: '3038-falcon', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("a state_admin who is R4 CANNOT claim allianceRank R5 on their ballot", async () => {
  const db = testEnv.authenticatedContext('sa-r4-falcon').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-r5-only_sa-r4-falcon'), {
    voteId: 'vote-r5-only', uid: 'sa-r4-falcon', email: 'sar4@x.com', nickname: '', rank: 1, allianceId: '3038-falcon', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_sa-r4-falcon'), {
    voteId: 'vote-open', uid: 'sa-r4-falcon', email: 'sar4@x.com', nickname: '', rank: 1, allianceId: '3038-falcon', allianceRank: 2,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check("a state_admin who is R4 CAN vote on an alliance-scope vote, as R4", async () => {
  const db = testEnv.authenticatedContext('sa-r4-falcon').firestore();
  await assertSucceeds(setDoc(doc(db, 'nap_ballots/vote-open_sa-r4-falcon'), {
    voteId: 'vote-open', uid: 'sa-r4-falcon', email: 'sar4@x.com', nickname: '', rank: 1, allianceId: '3038-falcon', allianceRank: 3,
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check('a ballot without allianceRank is rejected (an older cached client must reload)', async () => {
  const db = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(setDoc(doc(db, 'nap_ballots/vote-open_r5-eagle'), {
    voteId: 'vote-open', uid: 'r5-eagle', email: 'r5eagle@x.com', nickname: '', rank: 2, allianceId: '3038-eagle',
    selections: ['a'], votedAt: Date.now(),
  }));
});

await check('a state_admin who is R4 still keeps state_admin powers: hides a vote in their state', async () => {
  const db = testEnv.authenticatedContext('sa-r4-falcon').firestore();
  await assertSucceeds(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: true }));
  await assertSucceeds(updateDoc(doc(db, 'nap_votes/vote-open'), { hidden: false }));
});

await check('state_admin deletes a vote and its ballots (cascade)', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'nap_ballots/vote-open_r5-eagle')));
  await assertSucceeds(deleteDoc(doc(db, 'nap_ballots/vote-open_r4-active')));
  await assertSucceeds(deleteDoc(doc(db, 'nap_votes/vote-open')));
});

await check('superadmin deletes a vote in any state', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'nap_votes/vote-r5-only')));
});

// --- approver_directory: public, owner-written, rules-verified mirror of approvers ---
await testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'accounts/dir-sa'), { uid: 'dir-sa', email: 'dsa@x.com', role: 'state_admin', rank: 1, stateId: '4040', allianceId: '4040-owl', nickname: 'Owly', status: 'active', mfaEnrolled: true, requestedAt: 1 });
  await setDoc(doc(db, 'accounts/dir-r5'), { uid: 'dir-r5', email: 'dr5@x.com', role: 'r5', rank: 2, stateId: '4040', allianceId: '4040-fox', status: 'active', mfaEnrolled: true, requestedAt: 1 });
  await setDoc(doc(db, 'accounts/dir-r4'), { uid: 'dir-r4', email: 'dr4@x.com', role: 'r4', rank: 3, stateId: '4040', allianceId: '4040-fox', status: 'active', mfaEnrolled: true, requestedAt: 1 });
  await setDoc(doc(db, 'accounts/dir-pending'), { uid: 'dir-pending', email: 'dp@x.com', role: 'r4', rank: 3, stateId: '4040', allianceId: '4040-fox', status: 'pending', mfaEnrolled: true, requestedAt: 1 });
});

await check('approver_directory: a state_admin who is R4 mirrors their allianceRank too', async () => {
  const db = testEnv.authenticatedContext('sa-r4-falcon').firestore();
  await assertFails(setDoc(doc(db, 'approver_directory/sa-r4-falcon'), { uid: 'sa-r4-falcon', rank: 1, stateId: '3038', allianceId: '3038-falcon' }));
  await assertSucceeds(setDoc(doc(db, 'approver_directory/sa-r4-falcon'), { uid: 'sa-r4-falcon', rank: 1, stateId: '3038', allianceId: '3038-falcon', allianceRank: 3 }));
});

await check("approver_directory: an entry whose allianceRank no longer matches the account is stale — anyone may prune it", async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/sa-r4-falcon'), { allianceRank: 2 }, { merge: true }));
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'approver_directory/sa-r4-falcon')));
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/sa-r4-falcon'), { allianceRank: 3 }, { merge: true }));
});

await check('approver_directory: a superadmin with no alliance gets no entry', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertFails(setDoc(doc(db, 'approver_directory/super1'), { uid: 'super1', rank: 0 }));
});

await check("approver_directory: a superadmin tagged into an alliance mirrors it, listed under that alliance's state", async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/super1'), { allianceId: '3038-eagle' }, { merge: true }));
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertFails(setDoc(doc(db, 'approver_directory/super1'), { uid: 'super1', rank: 0, allianceId: '3038-eagle' }));
  await assertFails(setDoc(doc(db, 'approver_directory/super1'), { uid: 'super1', rank: 0, stateId: '9999', allianceId: '3038-eagle' }));
  await assertSucceeds(setDoc(doc(db, 'approver_directory/super1'), { uid: 'super1', rank: 0, stateId: '3038', allianceId: '3038-eagle' }));
});

await check("approver_directory: a superadmin's entry is NOT stale while it matches — nobody else can prune it", async () => {
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertFails(deleteDoc(doc(db, 'approver_directory/super1')));
});

await check("approver_directory: once the superadmin clears their alliance tag, anyone may prune the stale entry", async () => {
  await testEnv.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), 'accounts/super1'), { allianceId: deleteField() }, { merge: true }));
  const db = testEnv.authenticatedContext('r4-active').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'approver_directory/super1')));
});

await check('approver_directory: state_admin mirrors their own account exactly', async () => {
  const db = testEnv.authenticatedContext('dir-sa').firestore();
  await assertSucceeds(setDoc(doc(db, 'approver_directory/dir-sa'), { uid: 'dir-sa', rank: 1, stateId: '4040', allianceId: '4040-owl', nickname: 'Owly' }));
});

await check('approver_directory: R5 with no nickname mirrors their own account', async () => {
  const db = testEnv.authenticatedContext('dir-r5').firestore();
  await assertSucceeds(setDoc(doc(db, 'approver_directory/dir-r5'), { uid: 'dir-r5', rank: 2, stateId: '4040', allianceId: '4040-fox' }));
});

await check('approver_directory: owner cannot claim a different alliance, rank, or extra fields', async () => {
  const db = testEnv.authenticatedContext('dir-r5').firestore();
  await assertFails(setDoc(doc(db, 'approver_directory/dir-r5'), { uid: 'dir-r5', rank: 2, stateId: '4040', allianceId: '4040-owl' }));
  await assertFails(setDoc(doc(db, 'approver_directory/dir-r5'), { uid: 'dir-r5', rank: 1, stateId: '4040', allianceId: '4040-fox' }));
  await assertFails(setDoc(doc(db, 'approver_directory/dir-r5'), { uid: 'dir-r5', rank: 2, stateId: '4040', allianceId: '4040-fox', email: 'dr5@x.com' }));
});

await check('approver_directory: an R4 or pending candidate cannot list themselves', async () => {
  await assertFails(setDoc(doc(testEnv.authenticatedContext('dir-r4').firestore(), 'approver_directory/dir-r4'), { uid: 'dir-r4', rank: 3, stateId: '4040', allianceId: '4040-fox' }));
  await assertFails(setDoc(doc(testEnv.authenticatedContext('dir-pending').firestore(), 'approver_directory/dir-pending'), { uid: 'dir-pending', rank: 3, stateId: '4040', allianceId: '4040-fox' }));
});

await check('approver_directory: nobody can write someone else\'s entry', async () => {
  const db = testEnv.authenticatedContext('dir-sa').firestore();
  await assertFails(setDoc(doc(db, 'approver_directory/dir-r5'), { uid: 'dir-r5', rank: 2, stateId: '4040', allianceId: '4040-fox' }));
});

await check('approver_directory: a pending candidate can read their state\'s approvers', async () => {
  const db = testEnv.authenticatedContext('dir-pending').firestore();
  const snap = await assertSucceeds(getDocs(query(collection(db, 'approver_directory'), where('stateId', '==', '4040'))));
  assert.equal(snap.size, 2);
});

await check('approver_directory: signed-out visitors cannot read it', async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'approver_directory/dir-sa')));
});

await check('approver_directory: a still-accurate entry cannot be deleted by someone else', async () => {
  const db = testEnv.authenticatedContext('dir-pending').firestore();
  await assertFails(deleteDoc(doc(db, 'approver_directory/dir-r5')));
});

await check('approver_directory: once revoked, anyone signed in can prune the stale entry', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'accounts/dir-r5'), { status: 'suspended' }));
  const db = testEnv.authenticatedContext('dir-sa').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'approver_directory/dir-r5')));
});

await check('approver_directory: a renamed approver\'s entry becomes prunable', async () => {
  await testEnv.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'accounts/dir-sa'), { nickname: 'Owlbert' }));
  const db = testEnv.authenticatedContext('dir-pending').firestore();
  await assertSucceeds(deleteDoc(doc(db, 'approver_directory/dir-sa')));
});

// --- SvS history (svs_matchups / svs_presidents / svs_rotation) ---
const svsMatchup = (over = {}) => ({
  stateId: '3038', battleAt: Date.UTC(2026, 10, 7), opponentStateId: '3047', prepResult: 'win', battleResult: 'loss',
  updatedAt: 1, ...over,
});
const svsTerm = (over = {}) => ({
  stateId: '3038', startAt: Date.UTC(2026, 10, 7), kind: 'regular', allianceId: '3038-eagle', updatedAt: 1, ...over,
});

await check('svs: anyone, signed out too, can read matchups, terms and rotation', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'svs_matchups/3038-seed'), { ...svsMatchup(), updatedBy: 'sa-3038' });
    await setDoc(doc(ctx.firestore(), 'svs_presidents/3038-seed'), { ...svsTerm(), updatedBy: 'sa-3038' });
    await setDoc(doc(ctx.firestore(), 'svs_rotation/3038'), { stateId: '3038', order: ['3038-eagle'], updatedAt: 1, updatedBy: 'sa-3038' });
  });
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, 'svs_matchups/3038-seed')));
  await assertSucceeds(getDoc(doc(db, 'svs_presidents/3038-seed')));
  await assertSucceeds(getDoc(doc(db, 'svs_rotation/3038')));
});

await check('svs: a state_admin can record a matchup in their own state', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_matchups/3038-a'), { ...svsMatchup(), notes: 'close one', updatedBy: 'sa-3038' }));
});

await check('svs: a double loss (no president) and an unplayed round are valid matchups', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_matchups/3038-b'), { ...svsMatchup({ prepResult: 'loss', battleResult: 'loss' }), updatedBy: 'sa-3038' }));
  await assertSucceeds(setDoc(doc(db, 'svs_matchups/3038-c'), { ...svsMatchup({ prepResult: null, battleResult: null }), updatedBy: 'sa-3038' }));
});

await check('svs: a state_admin cannot write another state\'s matchups', async () => {
  const db = testEnv.authenticatedContext('sa-9999').firestore();
  await assertFails(setDoc(doc(db, 'svs_matchups/3038-x'), { ...svsMatchup(), updatedBy: 'sa-9999' }));
  await assertFails(deleteDoc(doc(db, 'svs_matchups/3038-seed')));
});

await check('svs: an R5 or signed-out visitor cannot write matchups', async () => {
  await assertFails(setDoc(doc(testEnv.authenticatedContext('r5-eagle').firestore(), 'svs_matchups/3038-y'), { ...svsMatchup(), updatedBy: 'r5-eagle' }));
  await assertFails(setDoc(doc(testEnv.unauthenticatedContext().firestore(), 'svs_matchups/3038-z'), svsMatchup()));
});

await check('svs: a superadmin can write any state\'s matchups', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_matchups/9999-a'), { ...svsMatchup({ stateId: '9999' }), updatedBy: 'super1' }));
});

await check('svs: a matchup with a bad result, opponent or extra field is rejected', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'svs_matchups/3038-d'), { ...svsMatchup({ prepResult: 'draw' }), updatedBy: 'sa-3038' }));
  await assertFails(setDoc(doc(db, 'svs_matchups/3038-d'), { ...svsMatchup({ opponentStateId: 'abc' }), updatedBy: 'sa-3038' }));
  await assertFails(setDoc(doc(db, 'svs_matchups/3038-d'), { ...svsMatchup({ extra: 1 }), updatedBy: 'sa-3038' }));
  await assertFails(setDoc(doc(db, 'svs_matchups/3038-d'), { ...svsMatchup(), updatedBy: 'someone-else' }));
});

await check('svs: a state_admin cannot move a matchup into another state', async () => {
  const db = testEnv.authenticatedContext('super1').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_matchups/9999-b'), { ...svsMatchup({ stateId: '9999' }), updatedBy: 'super1' }));
  const sa = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(sa, 'svs_matchups/9999-b'), { ...svsMatchup(), updatedBy: 'sa-3038' }));
});

await check('svs: a state_admin can record a president term for one of their alliances', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_presidents/3038-a'), {
    ...svsTerm({ kind: 'supreme', presidentName: 'Fab', matchupId: '3038-a' }), updatedBy: 'sa-3038',
  }));
});

await check('svs: a term for a non-existent or other-state alliance is rejected', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'svs_presidents/3038-b'), { ...svsTerm({ allianceId: '3038-ghost' }), updatedBy: 'sa-3038' }));
  const su = testEnv.authenticatedContext('super1').firestore();
  await assertFails(setDoc(doc(su, 'svs_presidents/9999-b'), { ...svsTerm({ stateId: '9999' }), updatedBy: 'super1' }));
});

await check('svs: a term with a bad kind is rejected, and an R5 cannot write terms', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertFails(setDoc(doc(db, 'svs_presidents/3038-c'), { ...svsTerm({ kind: 'king' }), updatedBy: 'sa-3038' }));
  const r5 = testEnv.authenticatedContext('r5-eagle').firestore();
  await assertFails(setDoc(doc(r5, 'svs_presidents/3038-c'), { ...svsTerm(), updatedBy: 'r5-eagle' }));
});

await check('svs: a state_admin can set and delete their own state\'s rotation, not another\'s', async () => {
  const db = testEnv.authenticatedContext('sa-3038').firestore();
  await assertSucceeds(setDoc(doc(db, 'svs_rotation/3038'), { stateId: '3038', order: ['3038-eagle', '3038-wolf'], updatedAt: 1, updatedBy: 'sa-3038' }));
  await assertFails(setDoc(doc(db, 'svs_rotation/9999'), { stateId: '9999', order: [], updatedAt: 1, updatedBy: 'sa-3038' }));
  await assertFails(setDoc(doc(db, 'svs_rotation/3038'), { stateId: '9999', order: [], updatedAt: 1, updatedBy: 'sa-3038' }));
  await assertSucceeds(deleteDoc(doc(db, 'svs_presidents/3038-a')));
  await assertSucceeds(deleteDoc(doc(db, 'svs_rotation/3038')));
});

await testEnv.cleanup();

console.log(`\n${passed} passed`);
if (process.exitCode) {
  console.error('SOME TESTS FAILED');
  process.exit(1);
} else {
  console.log('ALL TESTS PASSED');
}
