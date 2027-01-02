// Tests for the wrangler.toml reader used by the setup and operations scripts: placeholder
// detection decides whether scripts that touch the remote production database may run.
// Permanent. Run by `npm test`.
import { describe, expect, it } from 'vitest';
import {
  isPlaceholderValue,
  parseWranglerConfig,
  prodDatabaseConfigError,
} from '../../scripts/wrangler-config.js';

const TEMPLATE_TOML = `
name = "family-chores-staging"

[[d1_databases]]
binding = "DB"
database_name = "family-chores-staging"
database_id = "REPLACE_WITH_STAGING_D1_ID"

[env.production]
name = "family-chores"

[[env.production.d1_databases]]
binding = "DB"
database_name = "family-chores-prod"
database_id = "REPLACE_WITH_PRODUCTION_D1_ID"
`;

describe('wrangler.toml placeholders', () => {
  it('treats empty and template values as placeholders', () => {
    for (const value of ['', undefined, 'REPLACE_WITH_PRODUCTION_D1_ID', 'your-family-chores']) {
      expect(isPlaceholderValue(value)).toBe(true);
    }
    expect(isPlaceholderValue('11111111-2222-3333-4444-555555555555')).toBe(false);
    expect(isPlaceholderValue('family-chores-prod')).toBe(false);
  });

  it('reports an unconfigured production database in the template config', () => {
    const cfg = parseWranglerConfig(TEMPLATE_TOML);
    expect(cfg.prodDbName).toBe('family-chores-prod');
    expect(cfg.prodDbId).toBe('REPLACE_WITH_PRODUCTION_D1_ID');
    expect(prodDatabaseConfigError(cfg)).toContain('not configured yet');
  });

  it('accepts a configured production database', () => {
    const cfg = parseWranglerConfig(
      TEMPLATE_TOML.replace(
        'REPLACE_WITH_PRODUCTION_D1_ID',
        '11111111-2222-3333-4444-555555555555',
      ),
    );
    expect(prodDatabaseConfigError(cfg)).toBe('');
  });

  it('reports a missing production database id', () => {
    const cfg = parseWranglerConfig(
      'name = "family-chores-staging"\n[env.production]\nname = "x"\n',
    );
    expect(prodDatabaseConfigError(cfg)).toContain('not configured yet');
  });
});
