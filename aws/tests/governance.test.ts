import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runVerifiableEvidencePipeline,
  verifyS3EvidenceHash,
  StorageDeps,
  PipelineConfig,
} from '../src/lib/evidencePipeline';
import { handleEvaluate } from '../src/handlers/evaluate';
import { handleApprove } from '../src/handlers/approve';
import { handleAudit } from '../src/handlers/audit';
import { handleEvidenceVerify } from '../src/handlers/evidence';

const TEST_CONFIG: PipelineConfig = {
  tableName: 'sentinelmesh-governance-audit-test',
  bucketName: 'sentinelmesh-evidence-vault-test',
  mstRpcUrl: 'https://testnetrpc.mstblockchain.com',
  mstContractAddress: '0x0539fc70ee18fa936395c8dd6db623af6b43ceca',
};

function createInMemoryDeps(options?: {
  failS3?: boolean;
  failDdb?: boolean;
  failBlockchain?: boolean;
}): { deps: StorageDeps; ddbStore: Map<string, any>; s3Store: Map<string, string> } {
  const ddbStore = new Map<string, any>();
  const s3Store = new Map<string, string>();

  const deps: StorageDeps = {
    ddbDoc: {
      send: async (cmd: any) => {
        if (options?.failDdb) {
          throw new Error('Simulated DynamoDB ProvisionedThroughputExceededException');
        }
        const name = cmd.constructor.name;
        if (name === 'PutCommand') {
          const item = cmd.input.Item;
          if (cmd.input.ConditionExpression?.includes('attribute_not_exists') && ddbStore.has(item.event_id)) {
            throw new Error('ConditionalCheckFailedException: Duplicate event_id');
          }
          ddbStore.set(item.event_id, { ...item });
          return {};
        }
        if (name === 'GetCommand') {
          const item = ddbStore.get(cmd.input.Key.event_id);
          return { Item: item };
        }
        if (name === 'UpdateCommand') {
          const key = cmd.input.Key.event_id;
          const existing = ddbStore.get(key);
          if (!existing) throw new Error('Item not found');
          const vals = cmd.input.ExpressionAttributeValues;
          if (existing.approval_status !== vals[':pending']) {
            throw new Error('ConditionalCheckFailedException');
          }
          existing.approval_status = vals[':appStatus'];
          existing.execution_status = vals[':execStatus'];
          existing.approver_id = vals[':approver'];
          existing.approval_note = vals[':note'];
          existing.decided_at = vals[':decidedAt'];
          ddbStore.set(key, existing);
          return {};
        }
        if (name === 'QueryCommand' || name === 'ScanCommand') {
          let items = Array.from(ddbStore.values());
          if (cmd.input.ExpressionAttributeValues?.[':aid']) {
            items = items.filter((i) => i.agent_id === cmd.input.ExpressionAttributeValues[':aid']);
          }
          if (cmd.input.ExpressionAttributeValues?.[':dec']) {
            items = items.filter((i) => i.policy_decision === cmd.input.ExpressionAttributeValues[':dec']);
          }
          return { Items: items };
        }
        return {};
      },
    },
    s3: {
      send: async (cmd: any) => {
        if (options?.failS3) {
          throw new Error('Simulated S3 AccessDenied');
        }
        const name = cmd.constructor.name;
        if (name === 'PutObjectCommand') {
          s3Store.set(cmd.input.Key, String(cmd.input.Body));
          return { VersionId: 'v1_test_001' };
        }
        if (name === 'GetObjectCommand') {
          const body = s3Store.get(cmd.input.Key);
          if (!body) throw new Error('NoSuchKey');
          return {
            Body: {
              transformToString: async () => body,
            },
          };
        }
        return {};
      },
    },
    fetchFn: (async () => {
      if (options?.failBlockchain) {
        throw new Error('Simulated MST RPC ECONNREFUSED');
      }
      return {
        ok: true,
        json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x661000' }),
      } as any;
    }) as any,
  };

  return { deps, ddbStore, s3Store };
}

test('1. Allowed action evaluates to ALLOW and persists to S3 & DynamoDB', async () => {
  const { deps, ddbStore, s3Store } = createInMemoryDeps();
  const res = await runVerifiableEvidencePipeline(
    {
      agent_id: 'agent-data-analyzer',
      action_type: 'READ',
      resource: 'public/quarterly_security_metrics.pdf',
    },
    deps,
    TEST_CONFIG
  );

  assert.equal(res.decision, 'ALLOW');
  assert.equal(res.policy_id, 'POL-A');
  assert.equal(res.storage_status, 'PERSISTED');
  assert.equal(res.dynamodb_status, 'PERSISTED');
  assert.ok(res.evidence_hash.startsWith('0x') && res.evidence_hash.length === 66);
  assert.ok(s3Store.has(`evidence/${res.event_id}.json`));
  assert.ok(ddbStore.has(res.event_id));
});

test('2. Blocked action evaluates to BLOCK and persists cryptographic evidence', async () => {
  const { deps } = createInMemoryDeps();
  const res = await runVerifiableEvidencePipeline(
    {
      agent_id: 'agent-guest',
      action_type: 'READ',
      resource: 'restricted/production_vault_keys.env',
    },
    deps,
    TEST_CONFIG
  );

  assert.equal(res.decision, 'BLOCK');
  assert.equal(res.policy_id, 'POL-B');
  assert.equal(res.derived_risk_level, 'HIGH');
  assert.equal(res.storage_status, 'PERSISTED');
});

test('3. Approval-required action evaluates to REQUIRE_APPROVAL and supports conditional approval', async () => {
  const { deps, ddbStore } = createInMemoryDeps();
  const evalRes = await runVerifiableEvidencePipeline(
    {
      agent_id: 'agent-financial-bot',
      action_type: 'DELETE',
      resource: 'db://ledger/transactions_2025',
    },
    deps,
    TEST_CONFIG
  );

  assert.equal(evalRes.decision, 'REQUIRE_APPROVAL');
  assert.equal(evalRes.approval_status, 'PENDING');
  assert.equal(ddbStore.get(evalRes.event_id)?.approval_status, 'PENDING');

  const approveResp: any = await handleApprove(
    {
      headers: { 'x-admin-key': 'test-admin-secret-key-123' },
      body: JSON.stringify({ event_id: evalRes.event_id, decision: 'APPROVED', approver_id: 'cso-admin' }),
    } as any,
    deps,
    TEST_CONFIG,
    'test-admin-secret-key-123'
  );

  assert.equal(approveResp.statusCode, 200);
  assert.equal(ddbStore.get(evalRes.event_id)?.approval_status, 'APPROVED');
});

test('4. Invalid request returns 400 validation error', async () => {
  const { deps } = createInMemoryDeps();
  const resp: any = await handleEvaluate(
    { body: JSON.stringify({ agent_id: '', action_type: 'READ', resource: 'public/x' }) } as any,
    deps,
    TEST_CONFIG
  );
  assert.equal(resp.statusCode, 400);
  const body = JSON.parse(resp.body);
  assert.match(body.error, /agent_id/i);
});

test('5. S3 evidence persistence stores canonical JSON with matching SHA-256', async () => {
  const { deps, s3Store } = createInMemoryDeps();
  const res = await runVerifiableEvidencePipeline(
    { agent_id: 'agent-data-analyzer', action_type: 'UPDATE', resource: 'db://analytics/daily' },
    deps,
    TEST_CONFIG
  );

  const storedJson = s3Store.get(`evidence/${res.event_id}.json`);
  assert.ok(storedJson);
  const parsed = JSON.parse(storedJson!);
  assert.equal(parsed.evidence_hash, res.evidence_hash);
  assert.equal(parsed.policy_decision, 'ALLOW');
});

test('6. DynamoDB conditional write prevents duplicate records on retry', async () => {
  const { deps } = createInMemoryDeps();
  const first = await runVerifiableEvidencePipeline(
    { agent_id: 'agent-data-analyzer', action_type: 'READ', resource: 'public/doc.pdf' },
    deps,
    TEST_CONFIG,
    'evt_fixed_id_001'
  );
  assert.equal(first.dynamodb_status, 'PERSISTED');

  const retry = await runVerifiableEvidencePipeline(
    { agent_id: 'agent-data-analyzer', action_type: 'READ', resource: 'public/doc.pdf' },
    deps,
    TEST_CONFIG,
    'evt_fixed_id_001'
  );
  assert.equal(retry.dynamodb_status, 'FAILED');
  assert.match(retry.storage_error || '', /Duplicate/i);
});

test('7. Evidence hash verification detects both intact and tampered S3 payloads', async () => {
  const { deps, s3Store } = createInMemoryDeps();
  const res = await runVerifiableEvidencePipeline(
    { agent_id: 'agent-data-analyzer', action_type: 'READ', resource: 'public/audit.pdf' },
    deps,
    TEST_CONFIG
  );

  const intact = await verifyS3EvidenceHash(res.event_id, deps, TEST_CONFIG);
  assert.equal(intact?.integrity_verified, true);
  assert.equal(intact?.status, 'INTACT');

  // Tamper with stored S3 object
  const original = JSON.parse(s3Store.get(`evidence/${res.event_id}.json`)!);
  original.resource = 'restricted/tampered_target.env';
  s3Store.set(`evidence/${res.event_id}.json`, JSON.stringify(original));

  const tampered = await verifyS3EvidenceHash(res.event_id, deps, TEST_CONFIG);
  assert.equal(tampered?.integrity_verified, false);
  assert.equal(tampered?.status, 'TAMPERED');
});

test('8. Failed storage operation reports 502 and storage_status FAILED safely', async () => {
  const { deps } = createInMemoryDeps({ failS3: true });
  const resp: any = await handleEvaluate(
    {
      body: JSON.stringify({
        agent_id: 'agent-data-analyzer',
        action_type: 'READ',
        resource: 'public/doc.pdf',
      }),
    } as any,
    deps,
    TEST_CONFIG
  );
  assert.equal(resp.statusCode, 502);
  const body = JSON.parse(resp.body);
  assert.equal(body.storage_status, 'FAILED');
  assert.match(body.error, /S3 PutObject failed/i);
});

test('9. Blockchain anchoring failure does NOT lose S3 or DynamoDB evidence', async () => {
  const { deps, ddbStore, s3Store } = createInMemoryDeps({ failBlockchain: true });
  const res = await runVerifiableEvidencePipeline(
    { agent_id: 'agent-data-analyzer', action_type: 'READ', resource: 'public/doc.pdf' },
    deps,
    TEST_CONFIG
  );

  assert.equal(res.storage_status, 'PERSISTED');
  assert.equal(res.dynamodb_status, 'PERSISTED');
  assert.equal(res.blockchain_anchoring_status, 'ANCHOR_FAILED');
  assert.ok(s3Store.has(`evidence/${res.event_id}.json`));
  assert.ok(ddbStore.has(res.event_id));
});

test('10. API Gateway error handling: malformed JSON (400), unauthorized approve (403), missing evidence (404), audit query (200)', async () => {
  const { deps } = createInMemoryDeps();

  const badJson: any = await handleEvaluate({ body: '{bad-json' } as any, deps, TEST_CONFIG);
  assert.equal(badJson.statusCode, 400);

  const unauthApprove: any = await handleApprove(
    { headers: {}, body: JSON.stringify({ event_id: 'evt_1', decision: 'APPROVED' }) } as any,
    deps,
    TEST_CONFIG,
    'test-admin-secret-key-123'
  );
  assert.equal(unauthApprove.statusCode, 403);

  const missingEv: any = await handleEvidenceVerify(
    { pathParameters: { eventId: 'evt_nonexistent' } } as any,
    deps,
    TEST_CONFIG
  );
  assert.equal(missingEv.statusCode, 404);

  const auditResp: any = await handleAudit({ queryStringParameters: {} } as any, deps, TEST_CONFIG);
  assert.equal(auditResp.statusCode, 200);
});
