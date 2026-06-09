import {
  Route53Client,
  ChangeResourceRecordSetsCommand,
  ListResourceRecordSetsCommand,
} from '@aws-sdk/client-route-53';
import { config } from './config.js';

// Lazily-constructed client so the module imports cleanly even when Route 53 is
// unused/unconfigured. Credentials are resolved by the AWS SDK's default chain
// (env vars or an attached IAM role) — we never handle them here.
let client;
function r53() {
  if (!client) client = new Route53Client({ region: config.awsRegion });
  return client;
}

function requireZone() {
  if (!config.route53HostedZoneId) {
    throw new Error('ROUTE53_HOSTED_ZONE_ID is not configured; cannot manage DNS');
  }
}

// Route 53 stores record names with a trailing dot. Normalize for comparison.
function normalizeName(name) {
  return (name.endsWith('.') ? name : `${name}.`).toLowerCase();
}

// Create or update (UPSERT) an A record: fqdn -> ip. Idempotent. Returns the
// submitted ChangeInfo (status is PENDING until Route 53 propagates the change).
export async function upsertARecord(fqdn, ip, ttl = config.dnsRecordTtl) {
  requireZone();
  const out = await r53().send(
    new ChangeResourceRecordSetsCommand({
      HostedZoneId: config.route53HostedZoneId,
      ChangeBatch: {
        Comment: `nginx-subdomain-api: upsert A ${fqdn}`,
        Changes: [
          {
            Action: 'UPSERT',
            ResourceRecordSet: {
              Name: fqdn,
              Type: 'A',
              TTL: ttl,
              ResourceRecords: [{ Value: ip }],
            },
          },
        ],
      },
    }),
  );
  return out.ChangeInfo;
}

// Look up an existing record set by exact name + type. Returns the full record
// set (needed verbatim to delete it) or null if there's no match.
export async function findRecord(fqdn, type = 'A') {
  requireZone();
  const wanted = normalizeName(fqdn);
  const out = await r53().send(
    new ListResourceRecordSetsCommand({
      HostedZoneId: config.route53HostedZoneId,
      // An exact match, if present, sorts first from this start position.
      StartRecordName: fqdn,
      StartRecordType: type,
      MaxItems: 1,
    }),
  );
  const match = (out.ResourceRecordSets || []).find(
    (r) => normalizeName(r.Name) === wanted && r.Type === type,
  );
  return match || null;
}

// List every record set for an exact name (any type) in the hosted zone.
// Route 53 returns record sets sorted by name then type, so we page from the
// wanted name and collect the contiguous run that matches it. Returns a
// possibly-empty array of the raw record sets.
export async function listRecords(fqdn) {
  requireZone();
  const wanted = normalizeName(fqdn);
  const matches = [];
  let startName = fqdn;
  let startType;

  // Page through results; stop as soon as we pass the wanted name.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const out = await r53().send(
      new ListResourceRecordSetsCommand({
        HostedZoneId: config.route53HostedZoneId,
        StartRecordName: startName,
        StartRecordType: startType,
      }),
    );
    const sets = out.ResourceRecordSets || [];
    let passed = false;
    for (const r of sets) {
      if (normalizeName(r.Name) === wanted) {
        matches.push(r);
      } else if (matches.length > 0) {
        // We've moved past the wanted name; nothing further can match.
        passed = true;
        break;
      }
    }
    if (passed || !out.IsTruncated) break;
    startName = out.NextRecordName;
    startType = out.NextRecordType;
  }

  return matches;
}

// Delete the A record for fqdn. Route 53 requires the record's exact current
// values to delete it, so we look it up first. Returns the ChangeInfo, or null
// if no such record exists (nothing to delete).
export async function deleteARecord(fqdn, type = 'A') {
  requireZone();
  const existing = await findRecord(fqdn, type);
  if (!existing) return null;
  const out = await r53().send(
    new ChangeResourceRecordSetsCommand({
      HostedZoneId: config.route53HostedZoneId,
      ChangeBatch: {
        Comment: `nginx-subdomain-api: delete ${type} ${fqdn}`,
        Changes: [{ Action: 'DELETE', ResourceRecordSet: existing }],
      },
    }),
  );
  return out.ChangeInfo;
}
