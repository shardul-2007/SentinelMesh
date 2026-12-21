import crypto from 'crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, GetCommand, UpdateCommand, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import {
  validateActionRequest,
  evaluatePolicyDeterministic,
  computeCanonicalEventHash,
  canonicalJsonStringify,
  computeSha256Hex,
} from '../../../frontend/src/lib/server/policyCore';

export interface StorageDeps {
  ddbDoc: {
    send: (cmd: any) => Promise<any>;
  };
  s3: {
    send: (cmd: any) => Promise<any>;
  };
  ddbRaw?: {
    send: (cmd: any) => Promise<any>;
  };
  fetchFn?: typeof fetch;
}

export function createDefaultDeps(): StorageDeps {
  const ddbClient = new DynamoDBClient({});
  const ddbDoc = DynamoDBDocumentClient.from(ddbClient, {
    marshallOptions: { removeUndefinedValues: true },
  });
  const s3 = new S3Client({});
  return { ddbDoc, ddbRaw: ddbClient, s3, fetchFn: fetch };
}

export interface PipelineConfig {
  tableName: string;
  bucketName: string;
  mstRpcUrl: string;
  mstContractAddress: string;
}

export function getConfigFromEnv(): PipelineConfig {
  return {
    tableName: process.env.AUDIT_TABLE_NAME || '',
    bucketName: process.env.EVIDENCE_BUCKET_NAME || '',
    mstRpcUrl: process.env.MST_RPC_URL || 'https://testnetrpc.mstblockchain.com',
    mstContractAddress: process.env.MST_CONTRACT_ADDRESS || '0x0539fc70ee18fa936395c8dd6db623af6b43ceca',
  };
}

export interface VerifiablePipelineResult {
  event_id: string;
  timestamp: string;
  agent_id: string;
  action_type: string;
  resource: string;
  decision: 'ALLOW' | 'BLOCK' | 'REQUIRE_APPROVAL';
  policy_id: string;
  policy_name: string;
  policy_version: string;
  derived_risk_level: string;
  execution_status: string;
  approval_status: string;
  reason: string;
  evidence_hash: string;
  s3_bucket: string;
  s3_key: string;
  s3_version_id?: string;
  storage_status: 'PERSISTED' | 'FAILED';
  storage_error?: string;
  dynamodb_status: 'PERSISTED' | 'FAILED';
  blockchain_anchoring_status: 'ANCHORED' | 'NOT_ANCHORED' | 'ANCHOR_FAILED';
  blockchain_block?: number;
  blockchain_error?: string;
}

/**
 * SentinelMesh Verifiable Evidence Pipeline (AWS Serverless Execution):
 * 1. Validates request schema
 * 2. Evaluates deterministic policy engine (shared policyCore)
 * 3. Canonicalizes evidence via RFC 8785 & hashes via SHA-256
 * 4. Stores canonical evidence JSON in private versioned Amazon S3 bucket
 * 5. Persists governance metadata in Amazon DynamoDB with conditional write (no duplicate retries)
 * 6. Probes MST Testnet EvidenceRegistry contract (handles blockchain failure without losing S3/DynamoDB evidence)
 */
export async function runVerifiableEvidencePipeline(
  rawBody: unknown,
  deps: StorageDeps,
  config: PipelineConfig,
  providedEventId?: string
): Promise<VerifiablePipelineResult> {
  const validated = validateActionRequest(rawBody);
  const evaluation = evaluatePolicyDeterministic(validated);

  const eventId = providedEventId || `evt_${crypto.randomBytes(6).toString('hex')}`;
  const timestamp = new Date().toISOString();

  const evidenceHash = computeCanonicalEventHash({
    event_id: eventId,
    timestamp,
    agent_id: validated.agent_id,
    action_type: validated.action_type,
    resource: validated.resource,
    policy_decision: evaluation.decision,
    policy_id: evaluation.policy_id,
    policy_version: evaluation.policy_version,
    reason: evaluation.reason,
    execution_mode: 'SIMULATED',
    parameters: validated.parameters,
  });

  // Never store raw sensitive payment credentials in S3/DynamoDB; store sanitized canonical evidence
  const canonicalPayloadObj = {
    action_type: validated.action_type,
    agent_id: validated.agent_id,
    canonical_version: '1.0.0',
    derived_risk_level: evaluation.derived_risk_level,
    event_id: eventId,
    evidence_hash: evidenceHash,
    execution_mode: 'SIMULATED',
    execution_status: evaluation.execution_status,
    approval_status: evaluation.approval_status,
    policy_decision: evaluation.decision,
    policy_id: evaluation.policy_id,
    policy_version: evaluation.policy_version,
    reason: evaluation.reason,
    resource: validated.resource,
    timestamp,
  };

  const canonicalEvidenceJson = canonicalJsonStringify(canonicalPayloadObj);
  const s3Key = `evidence/${eventId}.json`;

  let s3VersionId: string | undefined;
  let storageStatus: 'PERSISTED' | 'FAILED' = 'FAILED';
  let storageError: string | undefined;
  let dynamoStatus: 'PERSISTED' | 'FAILED' = 'FAILED';

  // Step 4: Store canonicalized evidence in S3
  if (!config.bucketName || !config.tableName) {
    throw new Error('AWS storage resources (EVIDENCE_BUCKET_NAME / AUDIT_TABLE_NAME) are not configured.');
  }

  try {
    const s3Res = await deps.s3.send(
      new PutObjectCommand({
        Bucket: config.bucketName,
        Key: s3Key,
        Body: canonicalEvidenceJson,
        ContentType: 'application/json',
        ServerSideEncryption: 'AES256',
        Metadata: {
          'sentinel-event-id': eventId,
          'sentinel-sha256': evidenceHash,
          'sentinel-policy-id': evaluation.policy_id,
        },
      })
    );
    s3VersionId = s3Res?.VersionId;
    storageStatus = 'PERSISTED';
  } catch (err: any) {
    storageStatus = 'FAILED';
    storageError = `S3 PutObject failed: ${err?.message || 'Unknown S3 error'}`;
  }

  // Step 5: Probe MST Testnet RPC (independent of AWS storage; never blocks or loses evidence)
  let blockchainStatus: 'ANCHORED' | 'NOT_ANCHORED' | 'ANCHOR_FAILED' = 'NOT_ANCHORED';
  let blockchainBlock: number | undefined;
  let blockchainError: string | undefined;

  try {
    const fetchImpl = deps.fetchFn || fetch;
    const rpcRes = await fetchImpl(config.mstRpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    });
    if (!rpcRes.ok) {
      throw new Error(`MST RPC HTTP ${rpcRes.status}`);
    }
    const rpcJson: any = await rpcRes.json();
    if (rpcJson?.result) {
      blockchainBlock = parseInt(rpcJson.result, 16);
      // Read-only verification from Lambda unless signer relayer is configured
      blockchainStatus = 'NOT_ANCHORED';
    } else {
      blockchainStatus = 'ANCHOR_FAILED';
      blockchainError = 'MST RPC returned empty blockNumber';
    }
  } catch (err: any) {
    blockchainStatus = 'ANCHOR_FAILED';
    blockchainError = err?.message || 'MST Testnet RPC unreachable';
  }

  // Step 6: Persist metadata in DynamoDB with conditional write (prevent duplicates on retry)
  try {
    await deps.ddbDoc.send(
      new PutCommand({
        TableName: config.tableName,
        Item: {
          event_id: eventId,
          agent_id: validated.agent_id,
          action_type: validated.action_type,
          resource: validated.resource,
          policy_decision: evaluation.decision,
          policy_id: evaluation.policy_id,
          policy_name: evaluation.policy_name,
          policy_version: evaluation.policy_version,
          derived_risk_level: evaluation.derived_risk_level,
          execution_status: evaluation.execution_status,
          approval_status: evaluation.approval_status,
          reason: evaluation.reason,
          timestamp,
          evidence_hash: evidenceHash,
          s3_bucket: config.bucketName,
          s3_key: s3Key,
          s3_version_id: s3VersionId || null,
          s3_storage_status: storageStatus,
          blockchain_anchoring_status: blockchainStatus,
          blockchain_block: blockchainBlock || null,
          blockchain_error: blockchainError || null,
        },
        ConditionExpression: 'attribute_not_exists(event_id)',
      })
    );
    dynamoStatus = 'PERSISTED';
  } catch (err: any) {
    dynamoStatus = 'FAILED';
    storageError = storageError
      ? `${storageError}; DynamoDB PutItem failed: ${err?.message || 'Unknown error'}`
      : `DynamoDB PutItem failed: ${err?.message || 'Unknown error'}`;
  }

  return {
    event_id: eventId,
    timestamp,
    agent_id: validated.agent_id,
    action_type: validated.action_type,
    resource: validated.resource,
    decision: evaluation.decision,
    policy_id: evaluation.policy_id,
    policy_name: evaluation.policy_name,
    policy_version: evaluation.policy_version,
    derived_risk_level: evaluation.derived_risk_level,
    execution_status: evaluation.execution_status,
    approval_status: evaluation.approval_status,
    reason: evaluation.reason,
    evidence_hash: evidenceHash,
    s3_bucket: config.bucketName,
    s3_key: s3Key,
    s3_version_id: s3VersionId,
    storage_status: storageStatus === 'PERSISTED' && dynamoStatus === 'PERSISTED' ? 'PERSISTED' : 'FAILED',
    storage_error: storageError,
    dynamodb_status: dynamoStatus,
    blockchain_anchoring_status: blockchainStatus,
    blockchain_block: blockchainBlock,
    blockchain_error: blockchainError,
  };
}

export async function verifyS3EvidenceHash(
  eventId: string,
  deps: StorageDeps,
  config: PipelineConfig
) {
  const ddbRes = await deps.ddbDoc.send(
    new GetCommand({
      TableName: config.tableName,
      Key: { event_id: eventId },
    })
  );
  const item = ddbRes?.Item;
  if (!item) {
    return null;
  }

  const s3Res = await deps.s3.send(
    new GetObjectCommand({
      Bucket: item.s3_bucket || config.bucketName,
      Key: item.s3_key || `evidence/${eventId}.json`,
    })
  );

  const rawText = await s3Res.Body.transformToString();
  const parsed = JSON.parse(rawText);

  const recomputedHash = computeCanonicalEventHash({
    event_id: parsed.event_id,
    timestamp: parsed.timestamp,
    agent_id: parsed.agent_id,
    action_type: parsed.action_type,
    resource: parsed.resource,
    policy_decision: parsed.policy_decision,
    policy_id: parsed.policy_id,
    policy_version: parsed.policy_version,
    reason: parsed.reason,
    execution_mode: parsed.execution_mode || 'SIMULATED',
    parameters: parsed.parameters || {},
  });

  const storedHash = String(item.evidence_hash || '');
  const hashMatches = recomputedHash.toLowerCase() === storedHash.toLowerCase();

  return {
    event_id: eventId,
    stored_hash: storedHash,
    recomputed_hash: recomputedHash,
    integrity_verified: hashMatches,
    status: hashMatches ? 'INTACT' : 'TAMPERED',
    s3_bucket: item.s3_bucket,
    s3_key: item.s3_key,
    blockchain_anchoring_status: item.blockchain_anchoring_status,
  };
}
