import { describe, expect, it } from 'vitest';

import { BillingProvider, validateEnvironment } from './environment';

describe('validateEnvironment', () => {
  it('allows long web-backed generation without automatic duplicate requests by default', () => {
    expect(validateEnvironment({})).toMatchObject({ OPENAI_TIMEOUT_MS: 600_000, OPENAI_MAX_RETRIES: 0, OPENAI_MAX_OUTPUT_TOKENS: 64_000 });
    expect(validateEnvironment({ OPENAI_TIMEOUT_MS: '900000', OPENAI_MAX_RETRIES: '1' })).toMatchObject({ OPENAI_TIMEOUT_MS: 900_000, OPENAI_MAX_RETRIES: 1 });
  });
  it('keeps planner tracing off by default and bounded to non-production stages', () => {
    expect(validateEnvironment({})).toMatchObject({ AI_PLANNER_DEBUG_ENABLED: false, AI_PLANNER_DEBUG_RETENTION_HOURS: 24 });
    expect(validateEnvironment({ AI_PLANNER_DEBUG_ENABLED: 'true', DEPLOYMENT_STAGE: 'dev' }).AI_PLANNER_DEBUG_ENABLED).toBe(true);
    expect(() => validateEnvironment({ AI_PLANNER_DEBUG_ENABLED: 'true', DEPLOYMENT_STAGE: 'prod' })).toThrow('restricted');
    expect(() => validateEnvironment({ AI_PLANNER_DEBUG_ENABLED: 'yes' })).toThrow('true or false');
    expect(() => validateEnvironment({ AI_PLANNER_DEBUG_RETENTION_HOURS: 169 })).toThrow('168 hours');
  });
  it('keeps plan upgrades disabled unless mock billing is explicitly selected', () => {
    expect(validateEnvironment({}).BILLING_PROVIDER).toBe(BillingProvider.Disabled);
    expect(validateEnvironment({ BILLING_PROVIDER: BillingProvider.Mock }).BILLING_PROVIDER).toBe(BillingProvider.Mock);
  });

  it('rejects unsupported billing providers', () => {
    expect(() => validateEnvironment({ BILLING_PROVIDER: 'store' })).toThrow(
      'BILLING_PROVIDER must be disabled or mock',
    );
  });

  it('allows mock upgrades in a deployed dev runtime', () => {
    expect(validateEnvironment({
      BILLING_PROVIDER: BillingProvider.Mock,
      DEPLOYMENT_STAGE: 'dev',
      NODE_ENV: 'production',
    }).BILLING_PROVIDER).toBe(BillingProvider.Mock);
  });

  it('never enables mock upgrades in prod', () => {
    expect(() => validateEnvironment({ BILLING_PROVIDER: BillingProvider.Mock, NODE_ENV: 'production' })).toThrow(
      'BILLING_PROVIDER=mock is not allowed in prod',
    );
    expect(() => validateEnvironment({
      BILLING_PROVIDER: BillingProvider.Mock,
      DEPLOYMENT_STAGE: 'prod',
    })).toThrow('BILLING_PROVIDER=mock is not allowed in prod');
  });
});
