import type { APIGatewayProxyResultV2 } from 'aws-lambda';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { createDefaultDeps, getConfigFromEnv, StorageDeps, PipelineConfig } from '../lib/evidencePipeline';

export async function handleHealth(
  deps: StorageDeps = createDefaultDeps(),
  config: PipelineConfig = getConfigFromEnv()
): Promise<APIGatewayProxyResultV2> {
  const checks: Record<string, { status: string; detail?: string }> = {
    lambda: { status: 'CONNECTED', detail: 'Serverless handler executing' },
    dynamodb: { status: 'NOT_CONFIGURED' },
    s3: { status: 'NOT_CONFIGURED' },
    mst_blockchain: { status: 'ERROR' },
  };

  if (config.tableName && deps.ddbRaw) {
    try {
      const ddb = await deps.ddbRaw.send(new DescribeTableCommand({ TableName: config.tableName }));
      checks.dynamodb = {
        status: ddb?.Table?.TableStatus === 'ACTIVE' ? 'CONNECTED' : 'DEGRADED',
        detail: `${config.tableName} (${ddb?.Table?.TableStatus || 'UNKNOWN'})`,
      };
    } catch (err: any) {
      checks.dynamodb = { status: 'ERROR', detail: err?.message || 'DescribeTable failed' };
    }
  }

  if (config.bucketName) {
    try {
      await deps.s3.send(new HeadBucketCommand({ Bucket: config.bucketName }));
      checks.s3 = { status: 'CONNECTED', detail: config.bucketName };
    } catch (err: any) {
      checks.s3 = { status: 'ERROR', detail: err?.message || 'HeadBucket failed' };
    }
  }

  try {
    const fetchImpl = deps.fetchFn || fetch;
    const res = await fetchImpl(config.mstRpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    });
    const data: any = await res.json();
    if (data?.result) {
      checks.mst_blockchain = {
        status: 'CONNECTED',
        detail: `MST Testnet Block #${parseInt(data.result, 16)}`,
      };
    } else {
      checks.mst_blockchain = { status: 'DEGRADED', detail: 'Empty RPC response' };
    }
  } catch (err: any) {
    checks.mst_blockchain = { status: 'ERROR', detail: err?.message || 'RPC unreachable' };
  }

  const allOk =
    checks.dynamodb.status === 'CONNECTED' &&
    checks.s3.status === 'CONNECTED' &&
    checks.mst_blockchain.status === 'CONNECTED';

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      overall_status: allOk ? 'CONNECTED' : 'DEGRADED',
      timestamp: new Date().toISOString(),
      services: checks,
    }),
  };
}

export const handler = async () => handleHealth();
