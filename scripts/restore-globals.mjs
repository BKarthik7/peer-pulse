import assert from 'node:assert/strict';

/** The source bootstrap identity must remain OID 10 for GRANTED BY restoration. */
export function preparePeerPulseGlobals(archive) {
  const sql = archive.toString('utf8');
  const creation = /^CREATE ROLE peerpulse_owner;\r?$/gm;
  assert.equal([...sql.matchAll(creation)].length, 1, 'Backup must contain exactly one PeerPulse bootstrap role declaration');
  // initdb already created this role. Preserve its ALTER ROLE (including password),
  // every other role, grantor, membership option and object ACL unchanged.
  return Buffer.from(sql.replace(creation, '-- peerpulse_owner already exists as the original bootstrap identity.'));
}
