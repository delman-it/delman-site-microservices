import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS deploy helper without type declarations
import { auditDeploySecrets, hasDeploySecretErrors } from '../../scripts/lib/audit-deploy-secrets.mjs';

const audit = (local: Record<string, string>, remote: Record<string, string>) =>
  hasDeploySecretErrors(auditDeploySecrets(local, remote, ['REQUIRED'], ['OPTIONAL']));

describe('auditDeploySecrets', () => {
  it('allows an optional key to be missing on both sides or added locally', () => {
    expect(audit({ REQUIRED: 'a' }, { REQUIRED: 'a' })).toBe(false);
    expect(audit({ REQUIRED: 'a', OPTIONAL: 'b' }, { REQUIRED: 'a' })).toBe(false);
  });

  it('blocks dropping an optional key that Cloud Run has, and missing required keys', () => {
    expect(audit({ REQUIRED: 'a' }, { REQUIRED: 'a', OPTIONAL: 'b' })).toBe(true);
    expect(audit({}, {})).toBe(true);
  });
});
